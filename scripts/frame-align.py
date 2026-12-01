"""CPU framing check (ORB features + RANSAC partial affine + Canny edge IoU); stdin JSON {source:base64,output:base64}.
Reports how the OUTPUT frame is zoomed/shifted/rotated relative to the SOURCE frame. No network access.
scale > 1: output is zoomed in; dx/dy: where the source centre lands in the output, as a fraction of width/height
(+dx = content moved right). edgeIou: dilated Canny edges, source vs output in the SAME (unaligned) frame, i.e. how
well the static structure (ceiling, shelves, desks) lines up as published; edgeIouAligned: after the estimated warp.

--realign OUT.png (2026-11-06, close-up re-composition): additionally warps the OUTPUT back towards the SOURCE framing at the
SOURCE resolution, using OUTPUT pixels only (fit_cover: the inverse of the estimated similarity, reduced just enough that the
output covers the whole frame; earlier versions filled the uncovered borders from the SOURCE and left a visible seam).
Writes OUT.png (the only file this script ever writes) and adds realign:{written,fitZoom,fitShift,filledFromSource,
transform (2x3, full-resolution source->output),after:{...same metrics on the realigned image}}."""
import os,json,sys,time,base64,math
os.environ['OPENCV_IO_MAX_IMAGE_PIXELS']='40000000'
try:
 import cv2,numpy as np
 cv2.setNumThreads(2)
except Exception:
 print(json.dumps({'status':'unavailable'}));sys.exit(0)
WIDTH=640
def decode(b64,flags=None):
 raw=base64.b64decode(b64,validate=True)
 if len(raw)>24*1024*1024:raise ValueError('Image too large')
 img=cv2.imdecode(np.frombuffer(raw,dtype=np.uint8),cv2.IMREAD_GRAYSCALE if flags is None else flags)
 if img is None:raise ValueError('Image decode failed')
 if img.shape[0]*img.shape[1]>40000000:raise ValueError('Image dimensions exceed limit')
 return img
def edges(g):
 e=cv2.Canny(cv2.GaussianBlur(g,(3,3),0),60,150)
 return cv2.dilate(e,np.ones((5,5),np.uint8))>0
def iou(a,b,mask):
 a=a&mask;b=b&mask;u=np.count_nonzero(a|b)
 return float(np.count_nonzero(a&b)/u) if u else 0.0
def measure(src,out):
 """src/out: grayscale. Returns (metrics dict, M on the 640-wide grid or None, grid height)."""
 H=int(round(src.shape[0]*WIDTH/src.shape[1]))
 # Both frames on the same 640-wide grid (the output is compared in the source's aspect ratio).
 s=cv2.resize(src,(WIDTH,H),interpolation=cv2.INTER_AREA);o=cv2.resize(out,(WIDTH,H),interpolation=cv2.INTER_AREA)
 clahe=cv2.createCLAHE(2.0,(8,8));s=clahe.apply(s);o=clahe.apply(o)
 orb=cv2.ORB_create(nfeatures=4000,fastThreshold=10)
 ks,ds=orb.detectAndCompute(s,None);ko,do=orb.detectAndCompute(o,None)
 res={'status':'aligned','width':WIDTH,'height':H,'keypoints':[len(ks),len(ko)],'matches':0,'inliers':0,'inlierRatio':0.0,'scale':None,'dx':None,'dy':None,'rotationDeg':None}
 M=None
 if ds is not None and do is not None and len(ks)>=8 and len(ko)>=8:
  pairs=cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(ds,do,k=2)
  good=[p[0] for p in pairs if len(p)==2 and p[0].distance<0.8*p[1].distance]
  res['matches']=len(good)
  if len(good)>=8:
   a=np.float32([ks[m.queryIdx].pt for m in good]);b=np.float32([ko[m.trainIdx].pt for m in good])
   M,inl=cv2.estimateAffinePartial2D(a,b,method=cv2.RANSAC,ransacReprojThreshold=3.0,maxIters=4000,confidence=0.995)
   if M is not None and inl is not None:
    n=int(inl.sum());res['inliers']=n;res['inlierRatio']=round(n/len(good),4)
    sc=math.hypot(M[0,0],M[1,0]);rot=math.degrees(math.atan2(M[1,0],M[0,0]))
    c=np.array([WIDTH/2,H/2,1.0]);p=M@c
    res.update(scale=round(sc,4),rotationDeg=round(rot,3),dx=round(float(p[0]-c[0])/WIDTH,4),dy=round(float(p[1]-c[1])/H,4))
   else:M=None
 if M is None:res['status']='no-alignment'
 es,eo=edges(s),edges(o);full=np.ones_like(es)
 res['edgeIou']=round(iou(es,eo,full),4)
 if M is not None:
  ws=cv2.warpAffine(s,M,(WIDTH,H));valid=cv2.warpAffine(np.full_like(s,255),M,(WIDTH,H))>0
  res['edgeIouAligned']=round(iou(edges(ws),eo,cv2.erode(valid.astype(np.uint8),np.ones((7,7),np.uint8))>0),4)
 return res,M,H
def full_resolution(M,src_w):
 """M maps source->output on the 640 grid; the same similarity at the source resolution (output resized to the source size)."""
 F=np.array(M,dtype=np.float64).copy();F[:,2]*=src_w/WIDTH
 return F
def fit_cover(F,w,h):
 """2026-11-06 (seam fix, QA 16:25:44 C: a line at the top and a cut head on the left). The full inverse warp of a zoomed-in
 or shifted output leaves uncovered borders; filling them from the SOURCE showed a visible seam wherever the generated image
 differs (people at the edge, the whole-image tone change). Instead, move the source-frame box as little as possible
 (zoom z <= 1 about the centre, then shift u) so that it stays inside the region the output really covers: the published image
 is made of output pixels only. Returns (A, z, (ux, uy)): aligned(p) = output(A p). The residual drift (1/z zoom, shift u) is
 measured again by the caller and judged by the normal framing limits."""
 L=F[:,:2];t=F[:,2];c=np.array([(w-1)/2.0,(h-1)/2.0])
 corners=np.array([[0,0],[w-1,0],[0,h-1],[w-1,h-1]],dtype=np.float64)
 Li=np.linalg.inv(L);q=(Li@(corners-t).T).T  # output corners in source coordinates
 xs=np.sort(q[:,0]);ys=np.sort(q[:,1])
 xl,xr,yt,yb=xs[1],xs[2],ys[1],ys[2]  # conservative axis-aligned box inside the covered quadrilateral
 def build(z,u):
  return np.hstack([z*L,(L@((1-z)*c+u)+t).reshape(2,1)])
 def inside(A):
  p=(A[:,:2]@corners.T).T+A[:,2]
  return bool(np.all(p[:,0]>=-0.5)&np.all(p[:,0]<=w-0.5)&np.all(p[:,1]>=-0.5)&np.all(p[:,1]<=h-0.5))
 z=min(1.0,(xr-xl)/(w-1),(yb-yt)/(h-1))
 for _ in range(200):
  if z<=0.5:break
  hw,hh=z*(w-1)/2.0,z*(h-1)/2.0
  cx=min(max(c[0],xl+hw),xr-hw);cy=min(max(c[1],yt+hh),yb-hh)
  u=np.array([cx-c[0],cy-c[1]]);A=build(z,u)
  if inside(A):return A,z,(float(u[0]),float(u[1]))
  z-=0.002
 return None,z,(0.0,0.0)
def realign(src_color,out_color,F):
 """Output pixels moved back towards the source frame, made of OUTPUT pixels only (fit_cover). Returns (image, filled
 fraction (0 unless only sub-pixel edges), zoom z, shift u) or (None, ...) when no covering box exists."""
 h,w=src_color.shape[:2]
 o=cv2.resize(out_color,(w,h),interpolation=cv2.INTER_AREA if out_color.shape[1]>w else cv2.INTER_CUBIC)
 A,z,u=fit_cover(F,w,h)
 if A is None:return None,1.0,z,u
 warped=cv2.warpAffine(o,A,(w,h),flags=cv2.INTER_CUBIC|cv2.WARP_INVERSE_MAP,borderMode=cv2.BORDER_REPLICATE)
 cover=cv2.warpAffine(np.full((h,w),255,np.uint8),A,(w,h),flags=cv2.INTER_NEAREST|cv2.WARP_INVERSE_MAP,borderMode=cv2.BORDER_CONSTANT,borderValue=0)
 return warped,round(float(np.count_nonzero(cover==0))/(w*h),4),z,u
def main():
 out_path=None
 if len(sys.argv)>=3 and sys.argv[1]=='--realign':out_path=sys.argv[2]
 q=json.loads(sys.stdin.buffer.read(90*1024*1024))
 started=time.perf_counter()
 if out_path:
  src_c=decode(q['source'],cv2.IMREAD_COLOR);out_c=decode(q['output'],cv2.IMREAD_COLOR)
  src=cv2.cvtColor(src_c,cv2.COLOR_BGR2GRAY);out=cv2.cvtColor(out_c,cv2.COLOR_BGR2GRAY)
 else:
  src=decode(q['source']);out=decode(q['output'])
 res,M,H=measure(src,out)
 if out_path:
  info={'written':False}
  if M is not None:
   F=full_resolution(M,src.shape[1])
   img,filled,z,u=realign(src_c,out_c,F)
   if img is not None:
    if not cv2.imwrite(out_path,img):raise ValueError('write failed')
    after,_,_=measure(src,cv2.cvtColor(img,cv2.COLOR_BGR2GRAY))
    info={'written':True,'width':int(src.shape[1]),'height':int(src.shape[0]),'filledFromSource':filled,'fitZoom':round(float(z),4),'fitShift':[round(u[0]/src.shape[1],4),round(u[1]/src.shape[0],4)],'transform':[[round(float(v),6) for v in row] for row in F],
          'after':{k:after[k] for k in ('status','inliers','inlierRatio','scale','dx','dy','rotationDeg','edgeIou','edgeIouAligned') if k in after}}
  res['realign']=info
 res['ms']=round((time.perf_counter()-started)*1000)
 res['method']='orb-affine-partial-ransac-canny-v1'
 print(json.dumps(res))
if __name__=='__main__':
 try:main()
 except Exception:
  print(json.dumps({'status':'error'}))

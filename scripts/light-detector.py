"""Persistent CPU detector. JSON lines over stdio; image bytes stay on this PC."""
import os, sys, json, time, base64, io
from pathlib import Path
os.environ['TORCH_HOME']=os.environ.get('PEOPLE_DETECTOR_CACHE',str(Path.home()/'GitHub/speculative-memory_data/models/person-detector'))
import torch
from PIL import Image
from torchvision.models.detection import ssdlite320_mobilenet_v3_large, SSDLite320_MobileNet_V3_Large_Weights
torch.set_num_threads(2)
weights=SSDLite320_MobileNet_V3_Large_Weights.DEFAULT
model=ssdlite320_mobilenet_v3_large(weights=weights,progress=False).eval()
transform=weights.transforms()
with torch.inference_mode():
 for line in sys.stdin:
  request={}
  try:
   request=json.loads(line)
   started=time.perf_counter()
   image=Image.open(io.BytesIO(base64.b64decode(request['image'],validate=True))).convert('RGB')
   pred=model([transform(image)])[0]
   persons=[{'score':round(float(s),4),'box':[round(float(v),1) for v in b]} for l,s,b in zip(pred['labels'],pred['scores'],pred['boxes']) if int(l)==1 and float(s)>=.5]
   candidates=[{'score':round(float(s),4),'box':[round(float(v),1) for v in b]} for l,s,b in zip(pred['labels'],pred['scores'],pred['boxes']) if int(l)==1 and float(s)>=.15]
   result={'id':request['id'],'count':len(persons),'persons':persons,'candidates':candidates,'inferenceMs':round((time.perf_counter()-started)*1000,2)}
   if request.get('reference'):
    # 2026-11-08/12 added-person check: a confident person box that matches no NOW person box (IoU < .3) and whose pixels
    # changed a lot from NOW (mean abs grey difference at 640x360) is a newly drawn person, not a misfire on unchanged furniture.
    import numpy as np
    ref=Image.open(io.BytesIO(base64.b64decode(request['reference'],validate=True))).convert('L').resize((640,360))
    out=np.asarray(image.convert('L').resize((640,360)),dtype=np.float32);ref=np.asarray(ref,dtype=np.float32)
    sx,sy=640/image.width,360/image.height
    def iou(a,b):
     x1,y1,x2,y2=max(a[0],b[0]),max(a[1],b[1]),min(a[2],b[2]),min(a[3],b[3]);i=max(0,x2-x1)*max(0,y2-y1)
     u=(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-i
     return i/u if u>0 else 0
    unmatched=[]
    for p in persons:
     if max([iou(p['box'],q) for q in request.get('referenceBoxes',[])]+[0])>=.3:continue
     x1,y1,x2,y2=int(p['box'][0]*sx),int(p['box'][1]*sy),int(p['box'][2]*sx),int(p['box'][3]*sy)
     if x2-x1<4 or y2-y1<4:continue
     unmatched.append({**p,'diff':round(float(np.mean(np.abs(out[y1:y2,x1:x2]-ref[y1:y2,x1:x2]))),1)})
    result['unmatched']=unmatched
  except Exception as error:
   result={'id':request.get('id'),'error':str(error)}
  print(json.dumps(result),flush=True)



import unittest,sys,csv,io
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent))
from scenario_csv import parse,collect
from scenario_engine import validate

def text(rows):
    out=io.StringIO();w=csv.writer(out);w.writerow(['seconds','action','target','value']);w.writerows(rows);return out.getvalue()
def wait_of(value,sec=30):
    return parse(text([[sec,'wait','',value],[90,'end','','']]))['cues'][0]

class WaitTests(unittest.TestCase):
    def test_valid_forms(self):
        self.assertEqual(wait_of('区切り1|120'),{'id':'row-0002','atSec':30.0,'wait':{'label':'区切り1','timeoutSec':120.0}})
        self.assertEqual(wait_of('')['wait'],{'label':'','timeoutSec':None})
        self.assertEqual(wait_of('A')['wait'],{'label':'A','timeoutSec':None})
        self.assertEqual(wait_of(' A | 1.5 ')['wait'],{'label':'A','timeoutSec':1.5})
        self.assertEqual(wait_of('A|')['wait'],{'label':'A','timeoutSec':None})
        self.assertEqual(wait_of('|60')['wait'],{'label':'','timeoutSec':60.0})
        self.assertEqual(wait_of('x'*60)['wait']['label'],'x'*60)
        self.assertEqual(wait_of('a|3600')['wait']['timeoutSec'],3600.0)
        self.assertEqual(wait_of('a|1')['wait']['timeoutSec'],1.0)
    def test_invalid_forms(self):
        for value in ['x'*61,'a|b','a|0','a|0.5','a|3601','a|1|2','a|nan','a|-5']:
            with self.subTest(value=value),self.assertRaises(ValueError):wait_of(value)
    def test_target_must_be_blank(self):
        with self.assertRaises(ValueError):parse(text([[30,'wait','A',''],[90,'end','','']]))
    def test_not_at_second_zero(self):
        with self.assertRaisesRegex(ValueError,'wait cannot be at second 0'):parse(text([[0,'wait','','a'],[90,'end','','']]))
    def test_end_and_loop_rules(self):
        with self.assertRaises(ValueError):parse(text([[100,'wait','',''],[90,'end','','']]))
        parse(text([[90,'wait','',''],[90,'end','','']]))
        with self.assertRaises(ValueError):parse(text([[0,'loop','','true'],[90,'wait','',''],[90,'end','','']]))
        parse(text([[0,'loop','','true'],[60,'wait','',''],[90,'end','','']]))
    def test_unknown_action_lists_wait(self):
        _,issues=collect(text([[1,'nope','','']]))
        self.assertIn('generate, wait, note',issues[0]['message'])
    def test_engine(self):
        base={'version':1,'id':'x'}
        ok=validate({**base,'cues':[{'id':'c','atSec':5,'wait':{'label':'a','timeoutSec':None}}]})
        self.assertEqual(ok['cues'][0]['wait'],{'label':'a','timeoutSec':None})
        for extra in [{'settings':{'tone':0.1}},{'generate':True},{'note':'x'},{'hold':'pause'},{'prompts':{'A':'x'}}]:
            with self.subTest(extra=extra),self.assertRaises(ValueError):validate({**base,'cues':[{'id':'c','atSec':5,'wait':{'label':'a','timeoutSec':None},**extra}]})
        for w in [{'label':'a|b','timeoutSec':None},{'label':'x'*61,'timeoutSec':None},{'label':'a','timeoutSec':0},{'label':'a','timeoutSec':3601},{'label':'a','timeoutSec':True},{'label':5},{'label':'a','x':1},'a']:
            with self.subTest(w=w),self.assertRaises(ValueError):validate({**base,'cues':[{'id':'c','atSec':5,'wait':w}]})
if __name__=='__main__':unittest.main()

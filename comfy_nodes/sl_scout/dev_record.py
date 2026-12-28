"""Dev-only recorder node: runs the normal full model and stores full/small predictions per step."""
import os, time, torch, folder_paths, comfy.samplers, comfy.patcher_extension as pe, comfy.model_sampling as ms
from .engine import Canvas
class SLScoutRecord:
    @classmethod
    def INPUT_TYPES(s): return {"required":{"model":("MODEL",),"name":("STRING",{"default":"rec"}),"scales":("STRING",{"default":"0.5,0.667,0.75"})}}
    RETURN_TYPES=("MODEL",); FUNCTION="go"; CATEGORY="SL Multitasker/dev"
    def go(self,model,name,scales):
        m=model.clone(); sc=[float(v) for v in scales.split(",")]
        def outer(ex,*a,**k):
            g=ex.class_obj; g._rec=[]
            out=ex(*a,**k)
            d=os.path.join(folder_paths.get_output_directory(),"sl_scout_dev"); os.makedirs(d,exist_ok=True)
            torch.save({"steps":g._rec,"cfg":g.cfg,"flow":isinstance(g.model_patcher.model.model_sampling,ms.CONST)},os.path.join(d,name+".pt"))
            return out
        def pred(ex,x,ts,mo={},seed=None):
            g=ex.class_obj; mod=g.inner_model; flow=isinstance(mod.model_sampling,ms.CONST)
            c=[g.conds["positive"],g.conds["negative"]]
            def tm(f):
                torch.cuda.synchronize(); t=time.perf_counter(); r=f(); torch.cuda.synchronize(); return r,time.perf_counter()-t
            r={"sigma":ts[0].item(),"x":x.half().cpu(),"small":{}}
            (cu),r["t_full"]=tm(lambda:comfy.samplers.calc_cond_batch(mod,c,x,ts,mo))
            r["c"],r["u"]=[v.half().cpu() for v in cu]
            for s in sc:
                cv=Canvas(x.shape[-2],x.shape[-1],s)
                xl,sl=cv.shrink_noisy(x,ts[0],flow)
                lo,dt=tm(lambda:comfy.samplers.calc_cond_batch(mod,c,xl,sl.expand_as(ts).to(ts),mo))
                r["small"][s]={"c":lo[0].half().cpu(),"u":lo[1].half().cpu(),"t":dt,"size":cv.small}
            g._rec.append(r)
            return comfy.samplers.cfg_function(mod,cu[0],cu[1],g.cfg,x,ts,model_options=mo,cond=c[0],uncond=c[1])
        m.add_wrapper_with_key(pe.WrappersMP.OUTER_SAMPLE,"slrec",outer)
        m.add_wrapper_with_key(pe.WrappersMP.PREDICT_NOISE,"slrec",pred)
        return (m,)

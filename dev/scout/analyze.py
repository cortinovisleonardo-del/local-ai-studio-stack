"""Dev: compare ways to guess a full step from recorded runs."""
import sys, torch
torch.set_grad_enabled(False)
sys.path.insert(0, sys.argv[1])
from engine import Canvas
for p in sys.argv[2:]:
    d = torch.load(p); S = d["steps"]; w = d["cfg"]; n = len(S)
    F = lambda k: S[k]["x"].float()
    C = [s["c"].float() for s in S]; U = [s["u"].float() for s in S]; G = [u + w * (c - u) for c, u in zip(C, U)]
    rms = lambda a: a.pow(2).mean().sqrt().item()
    print("\n##", p.replace("\\", "/").split("/")[-1], tuple(S[0]["x"].shape), "cfg", w)
    print("sigma ", " ".join(f"{s['sigma']:.2f}" for s in S))
    print("t_full", " ".join(f"{s['t_full']:.2f}" for s in S))
    print("x0 rms", " ".join(f"{rms(g):.2f}" for g in G))
    for gap in (1, 2, 3, 4):
        print(f"gap{gap} stale ", " ".join("  - " if i < gap else f"{rms(G[i]-G[i-gap])/rms(G[i]):.2f}" for i in range(n)))
        print(f"gap{gap} linear", " ".join("  - " if i < 2*gap else f"{rms(G[i]-(G[i-gap]+(G[i-gap]-G[i-2*gap])*(S[i]['sigma']-S[i-gap]['sigma'])/(S[i-gap]['sigma']-S[i-2*gap]['sigma'])))/rms(G[i]):.2f}" for i in range(n)))
    for sc in S[0]["small"]:
        cv = Canvas(S[0]["x"].shape[-2], S[0]["x"].shape[-1], sc)
        LC = [cv.enlarge(s["small"][sc]["c"].float()) for s in S]; LU = [cv.enlarge(s["small"][sc]["u"].float()) for s in S]
        LG = [u + w * (c - u) for c, u in zip(LC, LU)]
        print(f"-- scale {sc} size {S[0]['small'][sc]['size']} area {cv.area:.2f} time ratio {sum(s['small'][sc]['t'] for s in S[2:])/sum(s['t_full'] for s in S[2:]):.2f}")
        print("small only  ", " ".join(f"{rms(G[i]-LG[i])/rms(G[i]):.2f}" for i in range(n)))
        lp = lambda a: cv.enlarge(cv.shrink_clean(a))
        print("  low band  ", " ".join(f"{rms(lp(G[i])-LG[i])/rms(G[i]):.2f}" for i in range(n)))
        DG = [C[i] + (w - 1) * (LC[i] - LU[i]) for i in range(n)]
        print("pos+smallcfg", " ".join(f"{rms(G[i]-DG[i])/rms(G[i]):.2f}" for i in range(n)))
        R = [G[i] - LG[i] for i in range(n)]
        for gap in (1, 2, 3, 4):
            print(f"gap{gap} scout      ", " ".join("  - " if i < gap else f"{rms(R[i]-R[i-gap])/rms(G[i]):.2f}" for i in range(n)))
            for tr in (0.5, 1.0):
                print(f"gap{gap} scout+tr{tr}", " ".join("  - " if i < 2*gap else f"{rms(R[i]-(R[i-gap]+tr*(R[i-gap]-R[i-2*gap])*(S[i]['sigma']-S[i-gap]['sigma'])/(S[i-gap]['sigma']-S[i-2*gap]['sigma'])))/rms(G[i]):.2f}" for i in range(n)))
            P = [(C[i]-U[i]) - (LC[i]-LU[i]) for i in range(n)]
            print(f"gap{gap} pos+push   ", " ".join("  - " if i < gap else f"{(w-1)*rms(P[i]-P[i-gap])/rms(G[i]):.2f}" for i in range(n)))

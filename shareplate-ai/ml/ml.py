"""SharePlate AI - ML + optimisation service.  Node calls:  python ml/ml.py  (JSON on stdin, JSON on stdout)."""
import sys, json, math, random, time, itertools
import numpy as np, pandas as pd
from sklearn.linear_model import Ridge
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error

MIN_DAYS, SPEED, RANGE = 28, 30.0, 5.0

def hv(a, b):
    r = math.radians
    h = math.sin(r(b[0]-a[0])/2)**2 + math.cos(r(a[0]))*math.cos(r(b[0]))*math.sin(r(b[1]-a[1])/2)**2
    return 12742*math.asin(math.sqrt(h))

# ---------------------------------------------------------------- R2: surplus prediction
def _daily(rows, days=90):
    if not rows: return pd.Series(dtype=float)
    df = pd.DataFrame(rows); df['date'] = pd.to_datetime(df['date'])
    s = df.groupby('date')['qty'].sum().sort_index().astype(float).asfreq('D', fill_value=0.0)
    return s.iloc[-days:]

def _feat(hist, date):  # lag1, lag2, lag7, 7-day mean, day-of-week one-hot (uses only past values)
    return [hist[-1], hist[-2], hist[-7], float(np.mean(hist[-7:]))] + [1.0 if date.dayofweek == k else 0.0 for k in range(7)]

def predict(rows):
    s = _daily(rows)
    if len(s) < MIN_DAYS or int((s > 0).sum()) < 10:
        return {"ok": False, "error": f"Insufficient history: need at least {MIN_DAYS} days with 10+ donation days (90 days recommended). Found {len(s)} days and {int((s > 0).sum())} donation days."}
    X, y, dates = [], [], []
    for i in range(7, len(s)):
        X.append(_feat(s.values[:i], s.index[i])); y.append(s.values[i]); dates.append(s.index[i])
    X, y = np.array(X), np.array(y); cut = int(len(X)*0.8)          # chronological split: train = earlier days, test = later days
    if len(X) - cut < 5: return {"ok": False, "error": "Insufficient history for a chronological test split (need 5+ test days)."}
    Xtr, Xte, ytr, yte = X[:cut], X[cut:], y[:cut], y[cut:]
    mk = {"ridge": lambda: Ridge(alpha=1.0), "random_forest": lambda: RandomForestRegressor(n_estimators=200, random_state=0)}
    preds = {"naive_7day_mean": Xte[:, 3]}
    for k, f in mk.items(): preds[k] = np.clip(f().fit(Xtr, ytr).predict(Xte), 0, None)
    mae = {k: round(float(mean_absolute_error(yte, p)), 2) for k, p in preds.items()}
    best = min(mae, key=mae.get)
    nxt = s.index[-1] + pd.Timedelta(days=1); xn = np.array([_feat(s.values, nxt)])
    nv = float(xn[0, 3]) if best == "naive_7day_mean" else float(max(0, mk[best]().fit(X, y).predict(xn)[0]))
    return {"ok": True, "history_days": len(s), "train_days": int(cut), "test_days": int(len(X)-cut), "mae_by_model": mae, "best_model": best, "mae": mae[best],
            "mean_actual_test": round(float(yte.mean()), 2),
            "test": [{"date": str(dates[cut+i].date()), "actual": round(float(yte[i]), 1), "predicted": round(float(preds[best][i]), 1)} for i in range(len(yte))],
            "history": [{"date": str(d.date()), "qty": float(v)} for d, v in s.items()],
            "next_day": {"date": str(nxt.date()), "predicted": round(nv, 1)}}

# ---------------------------------------------------------------- R2: waste-reduction simulation (30 donations, reproducible)
KINDS = ["cooked", "bakery", "produce", "packaged"]
def scenario(seed=42, n=30):
    r = random.Random(seed); b = (17.44, 78.35)
    ngos = [dict(id=i, lat=b[0]+r.uniform(-.03, .03), lng=b[1]+r.uniform(-.03, .03), diet=["any", "veg", "any", "veg", "any"][i], cap=r.randint(280, 420), needs=r.sample(KINDS, 2)) for i in range(5)]
    ds, t = [], 0
    for i in range(n):
        t += r.randint(5, 40)
        ds.append(dict(id=i, t=t, qty=r.randint(20, 90), diet=r.choice(["veg", "veg", "nonveg"]), kind=r.choice(KINDS), shelf=r.randint(45, 240), lat=b[0]+r.uniform(-.03, .03), lng=b[1]+r.uniform(-.03, .03)))
    return ngos, ds

def _eta(dist): return dist/SPEED*60 + 5
def sim_fcfs(ngos, ds):
    """Baseline: donations in arrival order; the NEAREST NGO claims first (first-come-first-served) and is not checked for diet, capacity or time at claim."""
    cap = {n["id"]: n["cap"] for n in ngos}; waste = 0
    for d in ds:
        near = [(hv((n["lat"], n["lng"]), (d["lat"], d["lng"])), n) for n in ngos]; near = [x for x in near if x[0] <= RANGE]
        if not near: waste += d["qty"]; continue
        dist, n = min(near, key=lambda x: x[0])
        if (n["diet"] == "veg" and d["diet"] == "nonveg") or _eta(dist) >= d["shelf"]: waste += d["qty"]; continue
        take = min(d["qty"], cap[n["id"]]); cap[n["id"]] -= take; waste += d["qty"] - take
    return waste

def sim_smart(ngos, ds):
    """Intelligent matching: same weights as lib/match.js; hard filters first, best score first, a donation may be split across NGOs."""
    cap = {n["id"]: n["cap"] for n in ngos}; waste = 0
    for d in ds:
        c = []
        for n in ngos:
            dist = hv((n["lat"], n["lng"]), (d["lat"], d["lng"])); eta = _eta(dist)
            if dist > RANGE or (n["diet"] == "veg" and d["diet"] == "nonveg") or eta >= d["shelf"] or cap[n["id"]] <= 0: continue
            sc = 30*max(0, 1-dist/RANGE) + 20*min(1, cap[n["id"]]/d["qty"]) + 20 + 15*min(1, (d["shelf"]-eta)/60) + (15 if d["kind"] in n["needs"] else 0)
            c.append((sc, n))
        left = d["qty"]
        for sc, n in sorted(c, key=lambda x: -x[0]):
            take = min(left, cap[n["id"]]); cap[n["id"]] -= take; left -= take
            if left <= 0: break
        waste += left
    return waste

def simulate(seed=42):
    def one(s):
        ngos, ds = scenario(s); tot = sum(d["qty"] for d in ds); wf, ws = sim_fcfs(ngos, ds), sim_smart(ngos, ds)
        return {"seed": s, "donations": len(ds), "total_qty": tot, "capacity_total": sum(n["cap"] for n in ngos), "fcfs_wasted": wf, "smart_wasted": ws,
                "fcfs_wasted_pct": round(100*wf/tot, 1), "smart_wasted_pct": round(100*ws/tot, 1), "reduction_pct": round(100*(wf-ws)/wf, 1) if wf else 0.0}
    main = one(seed); allr = [one(s) for s in range(1, 21)]; red = [x["reduction_pct"] for x in allr]
    return {"ok": True, "result": main, "target_pct": 20, "target_met": main["reduction_pct"] >= 20,
            "robustness_20_seeds": {"mean_reduction_pct": round(float(np.mean(red)), 1), "min": min(red), "max": max(red), "seeds_meeting_target": sum(r >= 20 for r in red)},
            "assumptions": ["5 NGOs (2 vegetarian-only) with daily capacity 280-420 meals; 30 donations of 20-90 meals, 1/3 non-veg, safe window 45-240 min.",
                            "Travel 30 km/h + 5 min handling; only NGOs within 5 km are reachable.",
                            "FCFS: the nearest NGO claims first and cannot refuse; food is wasted if diet is incompatible, it expires in transit, or capacity is exceeded.",
                            "Intelligent: hard filters (diet, time, capacity, radius), highest weighted score first, a donation can be split across NGOs.",
                            "Waste = meals not delivered to any NGO. Synthetic data generated from a fixed seed; results depend on these assumptions and are not field measurements."]}

# ---------------------------------------------------------------- R3: route optimisation
def _eval(order, D, ready, due, svc):
    t = dist = 0.0; prev = 0; legs = []; feas = True
    for k in order:
        d = D[prev][k]; dist += d; t += d/SPEED*60; arr = max(t, ready[k])
        if arr > due[k] + 1e-9: feas = False
        legs.append({"stop": k, "km": round(d, 2), "arrive_min": round(arr, 1), "wait_min": round(arr-t, 1)}); t = arr + svc; prev = k
    back = D[prev][0] if order else 0.0
    return dist + back, legs, feas, back

def _ortools(D, ready, due, dem, cap, svc):
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2   # optional dependency
    n = len(D); m = pywrapcp.RoutingIndexManager(n, 1, 0); r = pywrapcp.RoutingModel(m)
    di = r.RegisterTransitCallback(lambda a, b: int(D[m.IndexToNode(a)][m.IndexToNode(b)]*1000)); r.SetArcCostEvaluatorOfAllVehicles(di)
    ti = r.RegisterTransitCallback(lambda a, b: int(round(D[m.IndexToNode(a)][m.IndexToNode(b)]/SPEED*60)) + (svc if m.IndexToNode(a) else 0))
    r.AddDimension(ti, 600, 100000, False, "T"); T = r.GetDimensionOrDie("T")
    for k in range(1, n): T.CumulVar(m.NodeToIndex(k)).SetRange(int(math.floor(ready[k])), int(math.floor(due[k])))
    qi = r.RegisterUnaryTransitCallback(lambda a: dem[m.IndexToNode(a)]); r.AddDimensionWithVehicleCapacity(qi, 0, [int(cap)], True, "Q")
    p = pywrapcp.DefaultRoutingSearchParameters(); p.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    p.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH; p.time_limit.seconds = 1
    sol = r.SolveWithParameters(p)
    if not sol: return None
    i, order = sol.Value(r.NextVar(r.Start(0))), []
    while not r.IsEnd(i): order.append(m.IndexToNode(i)); i = sol.Value(r.NextVar(i))
    return order

def _builtin(D, ready, due, svc):
    n = len(D)-1; ks = list(range(1, n+1))
    if n <= 8:   # exact search over all orders (feasible first, then shortest)
        best = None
        for o in itertools.permutations(ks):
            d, _, f, _ = _eval(o, D, ready, due, svc); key = (not f, d)
            if best is None or key < best[0]: best = (key, list(o))
        return best[1]
    o = sorted(ks, key=lambda k: due[k]); cur = _eval(o, D, ready, due, svc); t0 = time.time(); imp = True   # 2-opt local search
    while imp and time.time()-t0 < 2:
        imp = False
        for i in range(n-1):
            for j in range(i+1, n):
                c = o[:i]+o[i:j+1][::-1]+o[j+1:]; e = _eval(c, D, ready, due, svc)
                if (not e[2], e[0]) < (not cur[2], cur[0] - 1e-9): o, cur, imp = c, e, True
    return o

def route(p):
    t0 = time.time(); depot = p["depot"]; svc = p.get("service_min", 5); cap = p.get("capacity", 10**9)
    stops = sorted(p["stops"], key=lambda s: s.get("posted", 0))          # posting order
    if not stops: return {"ok": False, "error": "No stops selected."}
    keep, load, dropped = [], 0, []
    for s in sorted(stops, key=lambda s: s["due"]):                        # capacity: keep the most urgent stops that fit
        if load + s["qty"] <= cap: keep.append(s["id"]); load += s["qty"]
        else: dropped.append(s["id"])
    stops = [s for s in stops if s["id"] in keep]; pts = [(depot["lat"], depot["lng"])] + [(s["lat"], s["lng"]) for s in stops]
    D = [[hv(a, b) for b in pts] for a in pts]; ready = [0]+[s.get("ready", 0) for s in stops]; due = [0]+[s["due"] for s in stops]; dem = [0]+[s["qty"] for s in stops]
    post = list(range(1, len(stops)+1)); pd_, _, pf, _ = _eval(post, D, ready, due, svc)
    engine, order = "builtin (exact search / 2-opt)", None
    if p.get("engine") != "builtin":
        try:
            order = _ortools(D, ready, due, dem, load, svc)
            if order is not None: engine = "Google OR-Tools"
        except Exception: order = None
    if order is None: order = _builtin(D, ready, due, svc)
    od, legs, of, back = _eval(order, D, ready, due, svc)
    red = round(100*(pd_-od)/pd_, 1) if pd_ > 0 else 0.0
    return {"ok": True, "engine": engine, "time_ms": round((time.time()-t0)*1000), "feasible": of, "dropped": dropped, "load": load, "capacity": None if cap >= 10**9 else cap,
            "optimized_km": round(od, 2), "posting_km": round(pd_, 2), "posting_feasible": pf, "reduction_pct": red, "meets_15pct": red >= 15,
            "total_minutes": round(legs[-1]["arrive_min"]+svc+back/SPEED*60, 1),
            "route": [{"order": i+1, "id": stops[l["stop"]-1]["id"], "lat": pts[l["stop"]][0], "lng": pts[l["stop"]][1], "leg_km": l["km"], "arrive_min": l["arrive_min"], "wait_min": l["wait_min"],
                       "window": [ready[l["stop"]], round(due[l["stop"]], 1)]} for i, l in enumerate(legs)],
            "posting_route": [{"id": stops[k-1]["id"], "lat": pts[k][0], "lng": pts[k][1]} for k in post], "return_km": round(back, 2), "depot": depot}

def main():
    try:
        p = json.load(sys.stdin); c = p.get("cmd")
        out = {"predict": lambda: predict(p["rows"]), "simulate": lambda: simulate(int(p.get("seed", 42))), "route": lambda: route(p)}[c]()
    except Exception as e: out = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    print(json.dumps(out))
if __name__ == "__main__": main()

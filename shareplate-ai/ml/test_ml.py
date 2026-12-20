import unittest, time, random, datetime as dt, json, subprocess, sys, os
sys.path.insert(0, os.path.dirname(__file__)); import ml

def history(days=90, seed=1):
    r = random.Random(seed); base = [12, 45, 45, 45, 45, 55, 30]; t = dt.date(2026, 1, 1); out = []
    for i in range(days): d = t + dt.timedelta(days=i); out.append({"date": str(d), "qty": max(5, base[(d.weekday()+1) % 7] + r.uniform(-8, 8))})
    return out

class R2(unittest.TestCase):
    def test_90_day_history_processed(self):
        s = ml._daily(history()); self.assertEqual(len(s), 90); self.assertTrue(s.index.is_monotonic_increasing)
    def test_prediction_mae_and_chronological_split(self):
        r = ml.predict(history()); self.assertTrue(r["ok"]); self.assertEqual(r["train_days"] + r["test_days"], 90 - 7)
        self.assertLess(max(x["date"] for x in r["history"][:r["train_days"]+7]), min(x["date"] for x in r["test"]))   # no leakage: all test days after training days
        self.assertEqual(set(r["mae_by_model"]), {"naive_7day_mean", "ridge", "random_forest"}); self.assertEqual(r["mae"], min(r["mae_by_model"].values()))
        self.assertLess(r["mae"], r["mean_actual_test"])   # better than predicting nothing
        self.assertTrue(all("actual" in t and "predicted" in t for t in r["test"]))
    def test_insufficient_data_explained(self):
        r = ml.predict(history(10)); self.assertFalse(r["ok"]); self.assertIn("Insufficient history", r["error"])
    def test_simulation_30_donations_reproducible(self):
        a, b = ml.simulate(42), ml.simulate(42); self.assertEqual(a, b); self.assertEqual(a["result"]["donations"], 30)
        x = a["result"]; self.assertGreaterEqual(x["fcfs_wasted"], 0); self.assertLessEqual(x["smart_wasted"], x["fcfs_wasted"])
        self.assertEqual(x["reduction_pct"], round(100*(x["fcfs_wasted"]-x["smart_wasted"])/x["fcfs_wasted"], 1))
        self.assertEqual(a["target_met"], x["reduction_pct"] >= 20)   # flag must follow the measured number
    def test_matching_compatibility(self):
        ngos = [dict(id=0, lat=17.44, lng=78.35, diet="veg", cap=500, needs=[])]; d = [dict(id=0, t=0, qty=30, diet="nonveg", kind="cooked", shelf=200, lat=17.44, lng=78.35)]
        self.assertEqual(ml.sim_smart(ngos, d), 30)          # veg-only NGO must never receive non-veg food
        d[0]["diet"] = "veg"; self.assertEqual(ml.sim_smart(ngos, d), 0)
    def test_expired_food_is_wasted(self):
        ngos = [dict(id=0, lat=17.44, lng=78.35, diet="any", cap=500, needs=[])]; d = [dict(id=0, t=0, qty=30, diet="veg", kind="cooked", shelf=3, lat=17.44, lng=78.35)]
        self.assertEqual(ml.sim_smart(ngos, d), 30)

STOPS = [(17.47, 78.38), (17.41, 78.33), (17.46, 78.34), (17.42, 78.37), (17.45, 78.31), (17.40, 78.36)]
def payload(**kw):
    p = {"depot": {"lat": 17.44, "lng": 78.35}, "stops": [{"id": i+1, "lat": a, "lng": b, "qty": 20, "ready": 0, "due": 240, "posted": i} for i, (a, b) in enumerate(STOPS)], "engine": "builtin"}; p.update(kw); return p

class R3(unittest.TestCase):
    def test_multi_stop_route_and_distance_comparison(self):
        r = ml.route(payload()); self.assertTrue(r["ok"]); self.assertEqual(len(r["route"]), 6); self.assertLessEqual(r["optimized_km"], r["posting_km"])
        self.assertAlmostEqual(r["reduction_pct"], 100*(r["posting_km"]-r["optimized_km"])/r["posting_km"], delta=0.2); self.assertEqual(r["meets_15pct"], r["reduction_pct"] >= 15)
    def test_runs_under_3_seconds(self):
        t = time.time(); ml.route(payload()); self.assertLess(time.time()-t, 3)
        big = payload(); big["stops"] += [{"id": 10+i, "lat": 17.4+i*.005, "lng": 78.3+i*.007, "qty": 5, "ready": 0, "due": 300, "posted": 10+i} for i in range(6)]
        t = time.time(); r = ml.route(big); self.assertLess(time.time()-t, 3); self.assertEqual(len(r["route"]), 12)
    def test_time_windows_respected(self):
        p = payload(); p["stops"][5]["due"] = 8; p["stops"][5]["lat"] = 17.442; p["stops"][5]["lng"] = 78.352   # very close stop with a tight deadline
        r = ml.route(p); self.assertTrue(r["feasible"]); self.assertEqual(r["route"][0]["id"], 6)             # must be visited first
        for s in r["route"]: self.assertLessEqual(s["arrive_min"], s["window"][1]); self.assertGreaterEqual(s["arrive_min"], s["window"][0])
    def test_capacity_drops_stops(self):
        r = ml.route(payload(capacity=60)); self.assertEqual(len(r["route"]), 3); self.assertEqual(len(r["dropped"]), 3); self.assertLessEqual(r["load"], 60)
    def test_cli_json(self):
        o = subprocess.run([sys.executable, ml.__file__], input=json.dumps(dict(payload(), cmd="route")), capture_output=True, text=True); self.assertTrue(json.loads(o.stdout)["ok"])
if __name__ == "__main__": unittest.main()

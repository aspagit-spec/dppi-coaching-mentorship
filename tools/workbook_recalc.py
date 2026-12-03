#!/usr/bin/env python3
"""Fill the original workbook with each test scenario, recalculate it with LibreOffice
and dump the workbook's own computed outputs to JSON (used by the parity test).

Usage: python3 -I tools/workbook_recalc.py <workbook.xlsx> <scenarios.json> <out.json>
"""
import json, os, shutil, subprocess, sys, tempfile
import openpyxl

wb_path, scen_path, out_path = sys.argv[1:4]
scen = json.load(open(scen_path))["scenarios"]
tmp = tempfile.mkdtemp()
results = []
for i, sc in enumerate(scen):
    wb = openpyxl.load_workbook(wb_path)
    mt, dv = wb["Mentorship Tool"], wb["Data Verification"]
    rows = {mt[f"A{r}"].value: r for r in range(24, 70)}
    for code, resp in sc["assessment"].items():
        mt[f"D{rows[code]}"] = resp
    dvrows = {dv[f"A{r}"].value: r for r in range(5, 20)}
    for code, v in sc["verification"].items():
        r = dvrows[code]
        for k, c in (("a", "E"), ("b", "F"), ("c", "G")):
            if v.get(k) is not None:
                dv[f"{c}{r}"] = v[k]
    fin = os.path.join(tmp, f"s{i}.xlsx")
    wb.save(fin)
    outdir = os.path.join(tmp, f"o{i}")
    subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx", "--outdir", outdir, fin],
                   check=True, capture_output=True)
    rc = openpyxl.load_workbook(os.path.join(outdir, f"s{i}.xlsx"), data_only=True)
    m, d = rc["Mentorship Tool"], rc["Data Verification"]
    res = {"name": sc["name"], "items": {}, "domains": {}, "dv": {}, "summary": {}}
    for code, r in rows.items():
        if code and "." in code:
            res["items"][code] = {"response": m[f"D{r}"].value, "score": m[f"E{r}"].value, "max": m[f"F{r}"].value}
    for r in range(73, 82):
        res["domains"][m[f"A{r}"].value] = {"pct": m[f"D{r}"].value, "points": m[f"E{r}"].value,
                                             "max": m[f"F{r}"].value, "rating": m[f"G{r}"].value}
    for code, r in dvrows.items():
        res["dv"][code] = {k: d[f"{c}{r}"].value for k, c in (("vfAB", "H"), ("vfAC", "I"), ("bEqualsC", "J"), ("status", "K"))}
    for k, r in (("abValid", 24), ("abAccurate", 25), ("abPct", 26), ("bcCompared", 27), ("bcMatch", 28), ("bcPct", 29)):
        res["summary"][k] = d[f"K{r}"].value
    results.append(res)
json.dump({"generatedBy": "LibreOffice recalculation of the original workbook", "results": results},
          open(out_path, "w"), indent=1, default=str)
shutil.rmtree(tmp)
print(f"recalculated {len(results)} scenarios -> {out_path}")

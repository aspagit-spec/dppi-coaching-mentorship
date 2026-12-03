#!/usr/bin/env python3
"""Generate a versioned digital template from the HMIS Coaching and Mentorship workbook.

Usage:  python3 -I tools/import_workbook.py <workbook.xlsx> <out.json>

Every field in the output carries a `cell` reference back to the workbook, so the
template doubles as the machine-readable workbook-to-field mapping. Wording,
codes and means of verification are copied verbatim; nothing is retyped.
"""
import hashlib
import json
import re
import sys

import openpyxl

src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src)
mt = wb["Mentorship Tool"]
dv = wb["Data Verification"]
li = wb["Lists"]


def col(ws, letter, start=2):
    vals = []
    r = start
    while ws[f"{letter}{r}"].value is not None:
        vals.append(str(ws[f"{letter}{r}"].value))
        r += 1
    return vals


lists = {}
for c in "ABCDEFGHIJK":
    lists[li[f"{c}1"].value] = {"cell": f"Lists!{c}2:{c}{1 + len(col(li, c))}", "values": col(li, c)}

# --- Section C domains and items -------------------------------------------
domains = []
for r in range(23, 70):
    code = mt[f"A{r}"].value
    if not code:
        continue
    text = mt[f"B{r}"].value
    if re.fullmatch(r"C\d", code):
        domains.append({"code": code, "title": text, "cell": f"'Mentorship Tool'!A{r}:B{r}", "items": []})
    elif re.fullmatch(r"C\d\.\d", code):
        resp_formula = mt[f"D{r}"].value
        auto = None
        if isinstance(resp_formula, str) and resp_formula.startswith("="):
            auto = "verification_accuracy" if "K26" in resp_formula else "verification_dhis2_match"
        domains[-1]["items"].append({
            "code": code,
            "text": text,
            "meansOfVerification": mt[f"C{r}"].value,
            "auto": auto,
            "cells": {
                "response": f"'Mentorship Tool'!D{r}",
                "score": f"'Mentorship Tool'!E{r}",
                "max": f"'Mentorship Tool'!F{r}",
                "findings": f"'Mentorship Tool'!G{r}",
            },
        })

summary_rows = {mt[f"A{r}"].value: r for r in range(73, 82)}
for d in domains:
    r = summary_rows[d["code"]]
    d["summaryCells"] = {"score": f"'Mentorship Tool'!D{r}", "points": f"'Mentorship Tool'!E{r}",
                         "max": f"'Mentorship Tool'!F{r}", "rating": f"'Mentorship Tool'!G{r}"}

# --- Tracers ----------------------------------------------------------------
tracers = []
for r in range(5, 20):
    code = dv[f"A{r}"].value
    base = code.split(".")[0]
    if not tracers or tracers[-1]["code"] != base:
        tracers.append({"code": base, "name": dv[f"B{r}"].value, "sourceRegister": dv[f"C{r}"].value,
                        "dhis2": {"dataElement": None, "categoryOptionCombo": None}, "rows": []})
    tracers[-1]["rows"].append({"code": code, "cells": {
        "month": f"'Data Verification'!D{r}", "recountA": f"'Data Verification'!E{r}",
        "summaryB": f"'Data Verification'!F{r}", "dhis2C": f"'Data Verification'!G{r}",
        "vfAB": f"'Data Verification'!H{r}", "vfAC": f"'Data Verification'!I{r}",
        "bEqualsC": f"'Data Verification'!J{r}", "status": f"'Data Verification'!K{r}",
        "reason": f"'Data Verification'!L{r}"}})

with open(src, "rb") as fh:
    sha = hashlib.sha256(fh.read()).hexdigest()

template = {
    "templateId": "HMIS-CM",
    "version": "1.0",
    "versionLabel": mt["A3"].value.split("|")[0].strip(),
    "status": "draft",
    "effectiveFrom": "2026-12-01",
    "title": mt["A2"].value,
    "owner": mt["A1"].value,
    "source": {"workbook": "HMIS_Coaching_and_Mentorship_Tool_standardized.xlsx", "sha256": sha},
    "instructions": {wb["Instructions"][f"B{r}"].value: wb["Instructions"][f"C{r}"].value
                     for r in range(5, 29) if wb["Instructions"][f"C{r}"].value},
    "scoring": {
        "responsePoints": {"Yes": 2, "Partial": 1, "No": 0},
        "excludedResponses": ["N/A"],
        "maxPointsPerItem": 2,
        "ratingThresholds": [{"rating": "Good", "min": 0.8}, {"rating": "Fair", "min": 0.5},
                             {"rating": "Poor", "min": 0}],
        "ratingSource": "'Mentorship Tool'!G73:G81 — IF(D>=0.8,'Good',IF(D>=0.5,'Fair','Poor'))",
        "note": mt["A82"].value,
    },
    "verification": {
        "monthsPerTracer": 3,
        "vfAccurateMin": 0.9,
        "vfAccurateMax": 1.1,
        "statusLabels": {"accurate": "Accurate", "above": "Under-reported", "below": "Over-reported"},
        "autoItems": {
            "C4.5": {"basis": "verification_accuracy", "cell": "'Data Verification'!K24:K26"},
            "C7.4": {"basis": "verification_dhis2_match", "cell": "'Data Verification'!K27:K29"},
        },
        "autoItemRules": {"yesAt": 1.0, "partialMin": 0.8},
        "instructions": dv["A2"].value,
        "note": dv["A31"].value,
    },
    "sections": {
        "visitFields": [
            {"key": "district", "label": mt["B6"].value, "cell": "'Mentorship Tool'!C6", "list": "Districts", "required": True},
            {"key": "chiefdom", "label": mt["B7"].value, "cell": "'Mentorship Tool'!C7"},
            {"key": "facilityName", "label": mt["B8"].value, "cell": "'Mentorship Tool'!C8", "required": True},
            {"key": "facilityType", "label": mt["B9"].value, "cell": "'Mentorship Tool'!C9", "list": "FacilityType"},
            {"key": "mflCode", "label": "MFL facility code", "cell": "'Mentorship Tool'!C10 (split)"},
            {"key": "dhis2OrgUnit", "label": "DHIS2 org unit UID", "cell": "'Mentorship Tool'!C10 (split)", "pattern": "^[A-Za-z][A-Za-z0-9]{10}$"},
            {"key": "inChargeName", "label": "Facility in-charge (name)", "cell": "'Mentorship Tool'!C11 (split)", "restricted": True},
            {"key": "inChargePhone", "label": "Facility in-charge (phone)", "cell": "'Mentorship Tool'!C11 (split)", "restricted": True},
            {"key": "mentorshipTeam", "label": mt["B12"].value, "cell": "'Mentorship Tool'!C12"},
            {"key": "visitDate", "label": mt["E6"].value, "cell": "'Mentorship Tool'!G6", "required": True},
            {"key": "visitType", "label": mt["E7"].value, "cell": "'Mentorship Tool'!G7", "list": "VisitType", "required": True},
            {"key": "reportingMonths", "label": mt["E8"].value, "cell": "'Mentorship Tool'!G8", "required": True},
            {"key": "ownership", "label": mt["E9"].value, "cell": "'Mentorship Tool'!G9", "list": "Ownership"},
            {"key": "gps", "label": mt["E10"].value, "cell": "'Mentorship Tool'!G10"},
            {"key": "previousVisitDate", "label": mt["E11"].value, "cell": "'Mentorship Tool'!G11"},
            {"key": "numberMentored", "label": mt["E12"].value, "cell": "'Mentorship Tool'!G12", "derived": "COUNTA(Attendance!B6:B35)"},
        ],
    },
    "domains": domains,
    "tracers": tracers,
    "lists": lists,
    "twgValidationItems": [
        {"key": "thresholds", "text": "Scoring thresholds (80% / 50%)"},
        {"key": "tracers", "text": "Tracer-indicator list"},
        {"key": "sourceRegisters", "text": "Source-register names (confirm against the revised HMIS tools)"},
        {"key": "hospitalWardModule", "text": "Whether hospitals need an additional ward-level module"},
    ],
    "twgDecisions": [],
    "sopDeadlines": {"submitToDhmtWorkingDays": 5},
}

n_items = sum(len(d["items"]) for d in domains)
assert n_items == 39, n_items
assert len(domains) == 8
assert len(lists["Districts"]["values"]) == 16
assert sum(len(t["rows"]) for t in tracers) == 15

with open(out, "w", encoding="utf-8") as fh:
    json.dump(template, fh, indent=2, ensure_ascii=False)
print(f"wrote {out}: {len(domains)} domains, {n_items} items, {len(tracers)} tracers, {len(lists)} lists")

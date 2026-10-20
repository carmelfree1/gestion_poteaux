"""Extrait les donnees du classeur Excel vers data/import.json (apercu avant import).
Usage: python tools/xlsx_to_json.py "chemin.xlsx" data/import.json"""
import sys, json, datetime, openpyxl
wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
d = lambda v: v.date().isoformat() if isinstance(v, datetime.datetime) else None
sp = wb['STOCKS PRESTATAIRES']
prest = []
for r in sp.iter_rows(min_row=5, max_row=13, values_only=True):
    if r[0]: prest.append({"nom": str(r[0]).strip(), "stock_initial": r[1]})
odoo = None
for r in sp.iter_rows(min_row=14, max_row=30, values_only=True):
    if r[0] and str(r[0]).startswith('Stock Odoo total'): odoo = {"valeur": r[4]}
    if r[0] and str(r[0]).startswith('Date du rel'): odoo["date_releve"] = d(r[4])
mouv, anomalies = [], []
for i, r in enumerate(wb['MOUVEMENTS'].iter_rows(min_row=5, values_only=True), start=5):
    if not any(r): continue
    t = {"ravitaillement": "RAVITAILLEMENT", "implantation": "IMPLANTATION"}.get(str(r[2] or '').strip().lower())
    if not (r[0] and r[1] and t and isinstance(r[3], (int, float)) and r[3] > 0):
        anomalies.append({"ligne": i, "valeur": [str(x) for x in r]}); continue
    mouv.append({"ligne": i, "date": d(r[0]), "prestataire": str(r[1]).strip(), "type": t, "quantite": int(r[3]), "commentaire": r[4]})
prets = [r for r in wb['PRETS POTEAUX'].iter_rows(min_row=5, values_only=True) if any(r[:4])]
json.dump({"prestataires": prest, "odoo": odoo, "mouvements": mouv, "prets_non_importes": len(prets), "anomalies": anomalies},
          open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(len(prest), "prestataires,", len(mouv), "mouvements,", len(anomalies), "anomalies")

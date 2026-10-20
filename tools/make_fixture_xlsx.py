"""Génère test/fixture.xlsx : classeur FICTIF (aucune donnée réelle) pour tester l'import Excel.
Usage : python tools/make_fixture_xlsx.py"""
import datetime as dt, openpyxl

d = lambda s: dt.datetime.fromisoformat(s)
wb = openpyxl.Workbook()

mv = wb.active; mv.title = 'MOUVEMENTS'
mv['A1'] = 'SUIVI DES MOUVEMENTS'; mv['A2'] = 'Saisir uniquement les ravitaillements et implantations.'
mv.append([]); mv.append([])  # lignes 3 et 4 : la ligne 4 sera remplacée par les en-têtes
for c, t in enumerate(['Date du mouvement', 'Prestataire', 'Type de mouvement', 'Quantité de poteaux', 'Commentaire'], 1): mv.cell(4, c, t)
lignes = [
    (d('2026-03-02'), 'alpha', 'Ravitaillement', 100, 'RAS'),            # 5 : nom en minuscules -> ALPHA
    (d('2026-03-03'), 'ALPHA', 'Implantation', 30, None),               # 6
    ('04/03/2026', 'BETA', 'Ravitaillement', 50, '=B7'),               # 7 : date en texte ; commentaire commençant par « = »
    (d('2026-03-05'), 'GAMMA', 'Ravitaillement', 10, None),             # 8 : prestataire inconnu
    (d('2026-03-06'), 'ALPHA', 'Implantation', -5, None),               # 9 : quantité négative
    (d('2026-03-06'), 'ALPHA', 'Transfert', 5, None),                   # 10 : type inconnu
    (d('2026-03-06'), None, 'Ravitaillement', 5, None),                 # 11 : prestataire manquant
    (d('2026-03-02'), 'ALPHA', 'Implantation', 20, None),               # 12 : même jour que la ligne 5, listée après
    (d('2026-03-02'), 'ALPHA', 'Ravitaillement', 100, 'RAS'),           # 13 : doublon de la ligne 5
    (None, 'BETA', 'Ravitaillement', 5, None),                          # 14 : date manquante
]
for i, l in enumerate(lignes, 5):
    for c, v in enumerate(l, 1):
        cell = mv.cell(i, c, v)
        if isinstance(v, dt.datetime): cell.number_format = 'dd/mm/yyyy'
mv['E7'].data_type = 's'   # le commentaire « =B7 » reste du texte

sp = wb.create_sheet('STOCKS PRESTATAIRES')
sp['A1'] = 'STOCK DES PARTENAIRES'; sp['A2'] = 'Saisir le stock initial si nécessaire.'
for c, t in enumerate(['Partenaire', 'Stock initial', 'Ravitaillements', 'Implantés', 'Stock disponible'], 1): sp.cell(4, c, t)
for i, (n, s) in enumerate([('ALPHA', 10), ('BETA', 0), ('DELTA', 5)], 5): sp.cell(i, 1, n); sp.cell(i, 2, s)
sp['A10'] = 'STOCK ODOO – SAISIE POUR LE TABLEAU DE BORD'
sp['A11'] = 'Stock Odoo total – tous poteaux'; sp['E11'] = 200
sp['A12'] = 'Date du relevé Odoo'; sp['E12'] = d('2026-03-01'); sp['E12'].number_format = 'dd/mm/yyyy'

pr = wb.create_sheet('PRETS POTEAUX')
pr['A4'] = 'Date'; pr['B4'] = 'Bénéficiaire'; pr['C4'] = 'Quantité'
pr.append([d('2026-03-02'), 'Superviseur X', 3]); pr.append([d('2026-03-03'), 'Superviseur Y', 2])

wb.save('test/fixture.xlsx')
print('test/fixture.xlsx écrit')

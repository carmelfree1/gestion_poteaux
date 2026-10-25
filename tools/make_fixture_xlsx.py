"""Génère test/fixture.xlsx : classeur FICTIF (aucune donnée réelle) pour tester l'import Excel.
Usage : python tools/make_fixture_xlsx.py"""
import datetime as dt, openpyxl

d = lambda s: dt.datetime.fromisoformat(s)
wb = openpyxl.Workbook()

mv = wb.active; mv.title = 'MOUVEMENTS'
mv['A1'] = 'SUIVI DES MOUVEMENTS'; mv['A2'] = 'Saisir uniquement les ravitaillements et implantations.'
mv.append([]); mv.append([])  # lignes 3 et 4 : la ligne 4 sera remplacée par les en-têtes
for c, t in enumerate(['Date du mouvement', 'Prestataire', 'Type de mouvement', 'Quantité de poteaux', 'Commentaire', 'Dossiers traités'], 1): mv.cell(4, c, t)
lignes = [
    (d('2026-03-02'), 'alpha', 'Ravitaillement', 100, 'RAS', None),            # 5 : nom en minuscules -> ALPHA (dossiers n/a : ravitaillement)
    (d('2026-03-03'), 'ALPHA', 'Implantation', 30, None, 3),               # 6
    ('04/03/2026', 'BETA', 'Ravitaillement', 50, '=B7', None),               # 7 : date en texte ; commentaire commençant par « = »
    (d('2026-03-05'), 'GAMMA', 'Ravitaillement', 10, None, None),             # 8 : prestataire inconnu
    (d('2026-03-06'), 'ALPHA', 'Implantation', -5, None, 1),               # 9 : quantité négative
    (d('2026-03-06'), 'ALPHA', 'Transfert', 5, None, None),                   # 10 : type inconnu
    (d('2026-03-06'), None, 'Ravitaillement', 5, None, None),                 # 11 : prestataire manquant
    (d('2026-03-02'), 'ALPHA', 'Implantation', 20, None, 2),               # 12 : même jour que la ligne 5, listée après
    (d('2026-03-02'), 'ALPHA', 'Ravitaillement', 100, 'RAS', None),           # 13 : doublon de la ligne 5
    (None, 'BETA', 'Ravitaillement', 5, None, None),                          # 14 : date manquante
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


# --- Implantations journalières (import depuis la page « Implantations journalières ») ---
wb2 = openpyxl.Workbook()
im = wb2.active; im.title = 'IMPLANTATIONS'
im['A1'] = 'IMPLANTATIONS JOURNALIERES'
for c, t in enumerate(['Date', 'Prestataire', 'Poteaux implantés', 'Dossiers traités', 'Commentaire'], 1): im.cell(3, c, t)
lignes2 = [
    (d('2026-02-01'), 'PRESTA A', 20, 2, 'chantier 1'),   # 4 : additionnée avec la ligne 5 (2+1 = 3 dossiers)
    (d('2026-02-01'), 'PRESTA A', 15, 1, 'chantier 2'),   # 5
    (d('2026-02-01'), 'PRESTA B', 40, 4, None),           # 6
    (d('2026-02-01'), 'PRESTA C', 12, 3, None),           # 7 : stock insuffisant (8 disponibles)
    (d('2026-02-02'), 'PRESTA B', 0, None, None),         # 8 : zéro, ignorée sans erreur (avant le contrôle des dossiers)
    (d('2026-02-02'), 'PRESTA A', None, None, None),      # 9 : vide, ignorée sans erreur
    (d('2026-02-02'), 'PRESTA D', 5, 1, None),            # 10 : prestataire inconnu
    ('03/02/2026', 'presta a', 10, 2, None),              # 11 : date en texte, casse normalisée
    (d('2026-02-03'), 'PRESTA B', -3, 1, None),           # 12 : quantité négative
    (None, 'PRESTA B', 7, 1, None),                       # 13 : sans date -> date par défaut
    (None, 'TOTAL', 99, None, None),                      # 14 : ligne de total ignorée
]
for i, l in enumerate(lignes2, 4):
    for c, v in enumerate(l, 1):
        cell = im.cell(i, c, v)
        if isinstance(v, dt.datetime): cell.number_format = 'dd/mm/yyyy'
wb2.save('test/fixture_implantations.xlsx')
print('test/fixture_implantations.xlsx écrit')

# --- Implantations sans colonne « Dossiers traités » (vérifie que l'import la réclame comme obligatoire) ---
wb3 = openpyxl.Workbook()
im3 = wb3.active; im3.title = 'IMPLANTATIONS'
for c, t in enumerate(['Date', 'Prestataire', 'Poteaux implantés'], 1): im3.cell(3, c, t)
im3.cell(4, 1, d('2026-02-01')).number_format = 'dd/mm/yyyy'
im3.cell(4, 2, 'PRESTA A'); im3.cell(4, 3, 20)
wb3.save('test/fixture_implantations_sans_dossiers.xlsx')
print('test/fixture_implantations_sans_dossiers.xlsx écrit')

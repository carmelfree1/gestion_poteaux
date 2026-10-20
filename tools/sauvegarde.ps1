# Sauvegarde de la base de production avec pg_dump : un fichier .dump horodaté, les 14 dernières sont conservées.
#   powershell -ExecutionPolicy Bypass -File tools\sauvegarde.ps1
# Lit dans .env : BACKUP_DATABASE_URL (adresse EXTERNE de la base ; à défaut DATABASE_URL).
# Pour une base distante qui exige TLS, ajoutez  ?sslmode=require  à l'adresse.
param([string]$Dossier = "$PSScriptRoot\..\sauvegardes", [int]$Garder = 14)
$ErrorActionPreference = 'Stop'

function Lire-Env($nom) {
  $f = Join-Path $PSScriptRoot '..\.env'
  if (-not (Test-Path $f)) { return $null }
  $l = Get-Content $f -Encoding UTF8 | Where-Object { $_ -match "^\s*$nom\s*=" } | Select-Object -First 1
  if ($l) { return ($l -replace "^\s*$nom\s*=\s*", '').Trim().Trim('"') }
}
$url = Lire-Env 'BACKUP_DATABASE_URL'; if (-not $url) { $url = Lire-Env 'DATABASE_URL' }
if (-not $url) { throw "Ni BACKUP_DATABASE_URL ni DATABASE_URL dans .env" }
if ($url -match '^(memory:|pglite:)') { throw "La base est PGlite (embarquée) : copiez simplement le dossier data\pgdata, pg_dump ne s'applique pas." }

$pgdump = (Get-Command pg_dump -ErrorAction SilentlyContinue).Source
if (-not $pgdump) { $pgdump = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName }
if (-not $pgdump) { throw "pg_dump introuvable : installez les outils clients PostgreSQL." }

New-Item -ItemType Directory -Force $Dossier | Out-Null
$fichier = Join-Path $Dossier ("poteaux-{0:yyyy-MM-dd_HHmm}.dump" -f (Get-Date))
& $pgdump --format=custom --no-owner --file $fichier $url
if ($LASTEXITCODE -ne 0) { Remove-Item $fichier -ErrorAction SilentlyContinue; throw "pg_dump a échoué (code $LASTEXITCODE)" }
"Sauvegarde créée : {0} ({1:N0} Ko)" -f $fichier, ((Get-Item $fichier).Length / 1KB)

# Rotation : on garde les $Garder plus récentes
Get-ChildItem $Dossier -Filter 'poteaux-*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Garder | Remove-Item -Force
"Sauvegardes conservées : {0}" -f (Get-ChildItem $Dossier -Filter 'poteaux-*.dump').Count

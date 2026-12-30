# Crée votre clé de signature Android et la dépose dans les secrets GitHub du dépôt.
# Une clé stable permet de mettre à jour l'application sans la désinstaller. À lancer une seule fois.
$ErrorActionPreference = 'Stop'
$repo = 'SinAurele/HouseModeler'
$dir = Join-Path $env:USERPROFILE '.housemodeler'
$jks = Join-Path $dir 'housemodeler.jks'
if (Test-Path $jks) { throw "Une clé existe déjà : $jks" }
New-Item -ItemType Directory -Force $dir | Out-Null
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$env:HM_PW = [Convert]::ToBase64String($bytes) -replace '[+/=]', 'x'
# OpenSSL est fourni avec Git pour Windows : Java n'est pas nécessaire.
$git = Split-Path (Split-Path (Get-Command git).Source)
$openssl = @("$git\ucrt64\bin\openssl.exe", "$git\mingw64\bin\openssl.exe", "$git\usr\bin\openssl.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $openssl) { throw 'OpenSSL introuvable : installez Git pour Windows' }
$pem = Join-Path $dir 'temporaire.pem'; $crt = Join-Path $dir 'temporaire.crt'
try {
  & $openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out $pem
  if ($LASTEXITCODE) { throw 'La création de la clé a échoué' }
  & $openssl req -x509 -new -key $pem -sha256 -days 10000 -subj '/CN=HouseModeler' -out $crt
  if ($LASTEXITCODE) { throw 'La création du certificat a échoué' }
  & $openssl pkcs12 -export -name housemodeler -inkey $pem -in $crt -out $jks -passout env:HM_PW
  if ($LASTEXITCODE) { throw 'La création du fichier de clé a échoué' }
} finally { Remove-Item $pem, $crt -ErrorAction SilentlyContinue }
[IO.File]::WriteAllText((Join-Path $dir 'mot-de-passe.txt'), $env:HM_PW)
[Convert]::ToBase64String([IO.File]::ReadAllBytes($jks)) | gh secret set HM_KEYSTORE_BASE64 --repo $repo
if ($LASTEXITCODE) { throw "La clé est créée dans $dir, mais son envoi à GitHub a échoué" }
$env:HM_PW | gh secret set HM_KEYSTORE_PASSWORD --repo $repo
if ($LASTEXITCODE) { throw "La clé est créée dans $dir, mais l'envoi du mot de passe à GitHub a échoué" }
Remove-Item Env:HM_PW
Write-Host "Clé créée dans $dir. Copiez ce dossier en lieu sûr : sans lui, plus aucune mise à jour ne sera possible."

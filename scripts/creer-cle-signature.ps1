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
& keytool -genkeypair -keystore $jks -storetype PKCS12 -alias housemodeler -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=HouseModeler' -storepass:env HM_PW
if ($LASTEXITCODE) { throw 'keytool a échoué' }
[IO.File]::WriteAllText((Join-Path $dir 'mot-de-passe.txt'), $env:HM_PW)
[Convert]::ToBase64String([IO.File]::ReadAllBytes($jks)) | gh secret set HM_KEYSTORE_BASE64 --repo $repo
$env:HM_PW | gh secret set HM_KEYSTORE_PASSWORD --repo $repo
Remove-Item Env:HM_PW
Write-Host "Clé créée dans $dir. Copiez ce dossier en lieu sûr : sans lui, plus aucune mise à jour ne sera possible."

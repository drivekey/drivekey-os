# R101 tester pack: assembles D\tester-pack from the kit, the page and the current trial image.
# -SkipImage keeps the stick image already in the pack (use while only the page or server changed).
param([switch]$SkipImage)
$ErrorActionPreference='Stop'
$W='C:\work'; $D="$W\robinhood-trial-20261207"; $P="$D\tester-pack"
$node="$W\drivekey-current-portable-r1\package\runtime\node.exe"; $anvil="$W\drivekey-current-portable-r10\package\tools\anvil.exe"; $S="$D\source\public"
New-Item -ItemType Directory -Force "$P\app\page\assets","$P\bin","$P\stick" | Out-Null
$env:NODE_PATH="$D\source\node_modules"; $env:NODE_NO_WARNINGS='1'
Push-Location $D
& $node "$D\source\node_modules\esbuild\bin\esbuild" kit\trial-server.ts --bundle --platform=node --format=cjs --outfile="$P\app\trial-server.cjs" --log-level=warning
if($LASTEXITCODE -ne 0){ throw 'server bundle failed' }
& $node "$D\source\node_modules\esbuild\bin\esbuild" kit\rh-trial.ts --bundle --platform=node --format=cjs --outfile="$D\kit\rh-trial.cjs" --log-level=warning
if($LASTEXITCODE -ne 0){ throw 'kit bundle failed' }
Pop-Location
Copy-Item "$D\kit\page\index.html" "$P\app\page\index.html" -Force
# The look of the DriveKey app: its font, mark, wallpaper and coin art, unchanged.
foreach($f in @("fonts\Inter-Variable.ttf","brand\glass\mark-96.png","brand\glass\wallpaper-dark.png","brand\glass\coins\coin-eth.png","brand\glass\coins\coin-usdg.png")){ Copy-Item "$S\$f" "$P\app\page\assets\" -Force }
Copy-Item "$S\fonts\Inter-OFL.txt" "$P\app\page\assets\" -Force
Copy-Item $node "$P\bin\node.exe" -Force; Copy-Item $anvil "$P\bin\anvil.exe" -Force
@'
@echo off
title DriveKey Robinhood Chain trial
cd /d "%~dp0"
"%~dp0bin\node.exe" "%~dp0app\trial-server.cjs"
echo.
pause
'@ | Set-Content -Encoding ascii "$P\START-TRIAL.cmd"
@'
@echo off
title DriveKey stick VM
cd /d "%~dp0"
"%~dp0bin\node.exe" "%~dp0app\trial-server.cjs" vm
echo.
pause
'@ | Set-Content -Encoding ascii "$P\START-STICK-VM.cmd"
@'
@echo off
title DriveKey trial: check this PC
cd /d "%~dp0"
"%~dp0bin\node.exe" "%~dp0app\trial-server.cjs" check
echo.
pause
'@ | Set-Content -Encoding ascii "$P\CHECK-PC.cmd"
# The guide travels with the pack: same text, pictures in the pack's own guide folder.
if(Test-Path "$D\screenshots\pack\guide"){
  New-Item -ItemType Directory -Force "$P\guide" | Out-Null; Copy-Item "$D\screenshots\pack\guide\*" "$P\guide\" -Force
  (Get-Content "$D\TRIAL-STEPS.md" -Raw -Encoding utf8).Replace('screenshots/pack/guide/','guide/') | Set-Content -Encoding utf8 "$P\TRIAL-STEPS.md"
}
if(-not $SkipImage){
  $img=(Get-Content "$D\os-image-path-r101-trial.txt").Trim(); $winImg='C:'+$img.Substring(6).Replace('/','\')
  $c=Get-Content "$winImg\compressed-image.json" -Raw | ConvertFrom-Json; $b=(Get-Content "$winImg\single-usb-build.json" -Raw | ConvertFrom-Json).bootLayout
  Get-ChildItem "$P\stick" -File | Remove-Item -Force
  Copy-Item "$winImg\$($c.filename)" "$P\stick\drivekey-r101-trial.img.xz"
  if((Get-FileHash "$P\stick\drivekey-r101-trial.img.xz" -Algorithm SHA256).Hash.ToLower() -ne $c.sha256){ throw 'copied image differs' }
  # The VM start expands the image with Node, which reads gzip but not xz: the same bytes, packed a second way.
  wsl -d Debian -u root bash -c "set -o pipefail; xz -dc '$img/$($c.filename)' | gzip -6 > '/work/robinhood-trial-20261207/tester-pack/stick/drivekey-r101-trial.img.gz'"
  if($LASTEXITCODE -ne 0){ throw 'gzip copy failed' }
  [ordered]@{imageId=$c.imageId; xz='drivekey-r101-trial.img.xz'; xzSHA256=$c.sha256; gz='drivekey-r101-trial.img.gz'; gzSHA256=(Get-FileHash "$P\stick\drivekey-r101-trial.img.gz" -Algorithm SHA256).Hash.ToLower()
    expandedBytes=$c.expandedBytes; expandedSHA256=$c.expandedSHA256; exchangeStartBytes=$b.exchangeStartBytes; exchangeLengthBytes=$b.exchangeLengthBytes } | ConvertTo-Json | Set-Content -Encoding ascii "$P\stick\image.json"
  "drivekey-r101-trial.img.xz  sha256 $($c.sha256)`r`nexpanded image (1 GiB)      sha256 $($c.expandedSHA256)" | Set-Content -Encoding ascii "$P\stick\SHA256.txt"
}
Get-ChildItem $P -Recurse -File | Where-Object { $_.FullName -notlike "$P\work\*" } | Select-Object @{n='file';e={$_.FullName.Substring($P.Length+1)}},Length | Format-Table -AutoSize | Out-String -Width 160

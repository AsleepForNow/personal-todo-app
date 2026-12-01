$ErrorActionPreference='Stop'
$authDirectory=Join-Path $env:LOCALAPPDATA 'AIInbox\reading-chatgpt'
$null=New-Item -ItemType Directory -Force -Path $authDirectory
$wrapped=Join-Path $authDirectory 'reader-key.dpapi'
if(-not(Test-Path -LiteralPath $wrapped)){
   $data=[Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
   try{
      $secret=ConvertTo-SecureString -AsPlainText -Force ([Convert]::ToBase64String($data))
      ConvertFrom-SecureString $secret | Set-Content -NoNewline -Encoding utf8 -LiteralPath $wrapped
   } finally {[Array]::Clear($data,0,$data.Length)}
}
$secure=ConvertTo-SecureString (Get-Content -Raw -LiteralPath $wrapped)
$env:SIWC_KEY_MEMORY=[Net.NetworkCredential]::new('',$secure).Password
$env:SIWC_DATA_DIR=$authDirectory
try {
 node (Join-Path $PSScriptRoot '..\server\authorize.mjs')
 exit $LASTEXITCODE
} finally {
 Remove-Item Env:SIWC_KEY_MEMORY,Env:SIWC_DATA_DIR -ErrorAction SilentlyContinue
}


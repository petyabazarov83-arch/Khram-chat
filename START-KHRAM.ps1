$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "          HRAM - LOCAL START" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "Docker Desktop не найден." -ForegroundColor Red
    Write-Host "Установи Docker Desktop для Windows, запусти его и повтори запуск."
    Write-Host "Официальная инструкция: https://docs.docker.com/desktop/setup/install/windows-install/"
    exit 1
}

try {
    docker compose version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose недоступен." }
    docker info | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Docker Desktop не запущен." }
} catch {
    Write-Host "Сначала запусти Docker Desktop и дождись состояния Running." -ForegroundColor Yellow
    Write-Host $_.Exception.Message
    exit 1
}

function New-RandomSecret([int]$bytes = 32) {
    $buffer = New-Object byte[] $bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
    return ([BitConverter]::ToString($buffer)).Replace('-', '').ToLowerInvariant()
}

if (-not (Test-Path (Join-Path $root '.env'))) {
    Write-Host "Создаю локальные секреты и настройки..."
    $envContent = @"
POSTGRES_DB=khram
POSTGRES_USER=khram
POSTGRES_PASSWORD=$(New-RandomSecret 32)
AUTH_JWT_SECRET=$(New-RandomSecret 48)
OWNER_SETUP_CODE=$(New-RandomSecret 32)
TEST_ACCOUNT_CODE=$(New-RandomSecret 24)
REQUIRE_AUTH=true
GEMINI_API_KEY=
TURN_URLS=
TURN_USERNAME=
TURN_CREDENTIAL=
"@
    Set-Content -Path (Join-Path $root '.env') -Value $envContent -Encoding ASCII
    Write-Host "Локальный файл .env создан. Секреты не отправляются в интернет." -ForegroundColor Green
} else {
    Write-Host "Использую уже существующий .env; его настройки не меняю." -ForegroundColor Green
}

Write-Host ""
Write-Host "Запускаю ХРАМ и локальную базу данных. Первый запуск может занять несколько минут..."
docker compose up -d --build
if ($LASTEXITCODE -ne 0) {
    Write-Host "Не удалось запустить контейнеры. Проверь Docker Desktop и повтори попытку." -ForegroundColor Red
    exit 1
}

$ready = $false
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 2
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/readyz' -UseBasicParsing -TimeoutSec 3
        if ($response.StatusCode -eq 200) { $ready = $true; break }
    } catch {}
}

if ($ready) {
    Write-Host ""
    Write-Host "ХРАМ запущен!" -ForegroundColor Green
    Write-Host "Адрес: http://localhost:3000" -ForegroundColor Cyan
    Write-Host "Данные сохраняются в Docker volumes на этом компьютере."
    Write-Host "Чтобы остановить сайт, запусти STOP-KHRAM.bat. Данные при этом сохранятся."
    Start-Process 'http://localhost:3000'
} else {
    Write-Host "Сервер пока не ответил. Последние логи:" -ForegroundColor Yellow
    docker compose logs --tail 80
    Write-Host "Можно повторно запустить START-KHRAM.bat после исправления ошибки."
    exit 1
}

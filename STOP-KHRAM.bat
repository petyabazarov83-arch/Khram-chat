@echo off
cd /d "%~dp0"
docker compose stop
echo.
echo Контейнеры остановлены. Данные и аккаунты сохранены.
pause

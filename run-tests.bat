@echo off
REM Testes com banco DESCARTAVEL. A URL vem do ambiente; nunca é gravada aqui.
if "%CEET_TEST_DATABASE_URL%"=="" (
  echo Defina CEET_TEST_DATABASE_URL no ambiente antes de executar os testes.
  echo Use um PostgreSQL descartavel - nunca o banco da instituicao.
  exit /b 1
)
set CEET_ALLOW_DB_TESTS=1
echo Banco de teste configurado (valor oculto).
echo.
node --import tsx --test --test-concurrency=1 tests\functional.test.ts tests\specific.test.ts tests\fase1.test.ts tests\manufacturer-uniqueness.test.ts tests\data-integrity.test.ts tests\multi-computer.test.ts tests\natural-key-uniqueness.test.ts

# Configuração no Vercel — Estoque CEET 2.0

documento de nomes de variáveis. **Não contém valores.** Os valores devem ser
definidos apenas em *Vercel → Project Settings → Environment Variables*.
Nunca commitar `.env` nem arquivos `*.backup-*`.

## Variáveis obrigatórias

| Nome | Finalidade | Observação |
| --- | --- | --- |
| `DATABASE_URL` | conexão PostgreSQL (Neon) | Define também o banco usado pelas migrations |
| `JWT_SECRET` | assinatura dos tokens | Ausente impede o carregamento da função de API |

## Variáveis opcionais

| Nome | Finalidade |
| --- | --- |
| `DATABASE_SSL` | `false` apenas para PostgreSQL local sem TLS; **não definir em produção** |
| `DATABASE_POOL_MAX` | tamanho do pool (padrão `10`) |
| `SMTP_HOST` | servidor de e-mail |
| `SMTP_PORT` | porta SMTP |
| `SMTP_SECURE` | TLS SMTP |
| `SMTP_FROM` | remetente |
| `SMTP_USER` | usuário SMTP |
| `SMTP_PASSWORD` | senha SMTP |
| `JOBS_TOKEN` | token do agendador `/api/v1/jobs/run` |
| `JOBS_USER_ID` | ID do administrador usado pelo agendador |
| `RTC_ICE_SERVERS` | servidores STUN/TURN para acompanhamento de tela |

## Somente para testes — NÃO definir em produção

| Nome | Finalidade |
| --- | --- |
| `CEET_TEST_DATABASE_URL` | banco PostgreSQL descartável |
| `CEET_ALLOW_DB_TESTS` | habilita escrita no banco de teste |
| `CEET_UI_BASE_URL` | base de instância local para testes de interface |

## Build e execução

- `buildCommand`: `npm run build:vercel` (Vite + PWA; o adaptador `api/index.ts` importa `server.ts` diretamente).
- `outputDirectory`: `dist`.
- Função: `api/index.ts`, `maxDuration: 60`.
- Node: ver campo `engines` de `package.json`.
- Rotas: `/api/*` → função de API; demais caminhos → `index.html` (SPA).
- `sw.js` é servido sem cache para permitir atualização do service worker.

## Antes de habilitar tráfego

1. Fazer cópia completa com `npm run backup`.
2. Aplicar as migrações com `npm run db:migrate` **fora** do pipeline de build (a build não roda migrations).
3. Confirmar que `admin@ceet.edu.br` ficou com `is_owner = true` e que não existe segundo OWNER.
4. Confirmar que as variáveis obrigatórias estão presentes no projeto da Vercel.

# Limites de execução e upload — análise e propostas

## 1. Uploads e tamanho de corpo

### Endpoints que recebem arquivos
| Endpoint | Formato | Limite atual |
| --- | --- | --- |
| `POST /api/v1/files` | anexo em base64 no JSON | `MAX_FILE_SIZE = 8 MB`; `express.json` aceita até 10 MB |
| `POST /api/v1/backup/restore-session/:id/chunks` | blocos base64 | blocos, enviados em várias requisições |
| `POST /api/v1/backup/restore` | snapshot JSON completo | **sem limite próprio** (depende só do Express) |
| `POST /api/v1/imports/preview` | até 500 linhas em JSON | validado em `db/importer.ts` |

### Impacto no Vercel
O Vercel limita o corpo da requisição a **4,5 MB antes** de invocar a função. Como anexos e snapshots trafegam em base64 (~33% de expansão), o arquivo real útil fica em torno de **3,3 MB**. Acima disso o cliente recebe um 413 opaco da plataforma, sem o JSON de erro da aplicação.

### Proposta compatível (preserva dados e funcionalidades)
1. **Imediata, sem mudança de comportamento:** manter `10mb` no Express para desenvolvimento local e usar `npm run backup` / `npm run restore` (CLI local) para bases grandes, como já documentado no README.
2. **Mudança recomendada (requer sua aprovação antes de aplicar):**
   - Tornar o limite configurável: `REQUEST_BODY_LIMIT`, com padrão `4.5mb` quando `VERCEL` estiver definido e `10mb` no desenvolvimento.
   - Ajustar `MAX_FILE_SIZE` no Vercel para ~3 MB para que a aplicação responda com `413 PAYLOAD_TOO_LARGE` em JSON, em vez do 413 opaco da plataforma.
   - Manter `ALLOWED_FILE_TYPES`, a whitelist de download seguro e o fluxo de blocos de backup **inalterados**.
3. **Para anexos grandes (fase posterior):** reutilizar o modelo de sessão+blocos já existente no backup. Isso exige nova tabela (nova migration) e não foi implementado nesta etapa.
4. **Interface:** avisar o usuário antes do envio quando o arquivo ultrapassar o limite, evitando requisição fadigada.

Nada disso foi alterado no código nesta auditoria.

## 2. Duração de execução (`maxDuration: 60`)

Operações que podem se aproximar ou ultrapassar 60 s em bases grandes:
- `GET /api/v1/backup/export` — leitura de todas as tabelas de negócio.
- `POST /api/v1/backup/restore-session/:id/commit` — substituição transacional de todas as tabelas e verificação de anexos.
- `POST /api/v1/imports/:id/commit` — até 500 linhas com verificações por linha.
- `POST /api/v1/notifications/dispatch` e `POST /api/v1/jobs/run` — envio de e-mails e geração de manutenções.

Propostas (sem aplicação):
- Manter 60 s se o plano atual impuser esse teto; caso o plano permita mais, elevar o `maxDuration` apenas para as rotas longas.
- Para bases grandes, preferir os scripts locais (`npm run backup`, `npm run restore`) em vez das rotas HTTP.
- Separar trabalhos longos em fila/agendador com status consultável, se o volume crescer.

## 3. Health check

- **Liveness** — `GET /api/v1/health/live`: responde 200 mesmo sem banco; indica que o processo está executando. **Implementado nesta auditoria.**
- **Readiness** — `GET /api/v1/health`: permanece como estava; responde 503 `SERVICE_UNAVAILABLE` quando o PostgreSQL não responde. Nenhuma mudança no login ou nesse endpoint.

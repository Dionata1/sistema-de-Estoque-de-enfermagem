# Estratégia de versionamento — Estoque CEET

## Estado atual (constatado na auditoria)
- O repositório Git existente tem raiz em `C:/Users/CEET Giuseppe Altoé`, **fora** da pasta do projeto.
- `git ls-files` retorna **0 arquivos**; não há commits (`HEAD` inexistente).
- Consequência: o código do sistema **não está versionado**, não há histórico e não há como revisar mudanças antes de publicar.

## Estratégia recomendada (somente local, sem push)
1. Inicializar um repositório dedicado **dentro da pasta do projeto**:
   - `git init` na raiz do projeto (a raiz atual do Windows não deve ser usada: ela contém arquivos pessoais alheios ao sistema).
   - Confirmar que `.gitignore` e `.vercelignore` estão presentes antes de qualquer `git add`.
2. Primeiro commit somente com arquivos do sistema:
   - `git add .` (com os ignores já aplicados), revisar com `git status` e `git diff --cached` antes de confirmar.
   - Nunca incluir `.env`, `.env.backup-*`, `*.bak-*`, `backups/` ou qualquer arquivo com credenciais.
   - Nunca incluir arquivos de teste com URLs reais de banco.
3. Política de branches:
   - `main` para versões homologadas; mudanças em branches curtas (`owner`, `deploy`, `correcoes`).
   - Commits pequenos, com mensagem objetiva em português.
4. Portão de qualidade antes de cada commit de código:
   - `npm run lint`
   - `npm test`
   - `npm run build`
   - `npx drizzle-kit check`
   - Para mudanças de banco: `npm run test:owner` em PostgreSQL descartável.
5. Segredos:
   - `.env.example` documenta **nomes**; valores ficam apenas no ambiente de execução.
   - Nenhum `JWT_SECRET`, `DATABASE_URL`, token ou hash de senha entra no repositório.
6. Publicação:
   - Configurar `remote` e fazer `push` **somente após autorização explícita**.
   - Não vincular o projeto à Vercel por CLI sem autorização.

## Situação
Nenhum `git init`, `git add`, `git commit`, `git remote` ou `git push` foi executado nesta auditoria.

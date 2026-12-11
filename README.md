# Estoque de Enfermagem CEET 2.0

Código atualizado a partir da cópia enviada em 18/11/2026. O pacote inclui o projeto completo, a compilação em `dist`, novas migrações, testes e notas da versão. Os dados reais da instituição não fazem parte deste ZIP.

## Instalação

Requer Node.js 24.15+ (linha 24) ou 22.22.2+ (linha 22) e um PostgreSQL acessível. Pode usar Neon. As dependências de teste também exigem essas versões mínimas.

1. Extraia a pasta inteira.
2. Execute `npm ci`.
3. Copie `.env.example` para `.env`. Preencha `DATABASE_URL` e `JWT_SECRET`. Para gerar um segredo, use `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
4. Execute `npm run db:migrate`. As migrações 0008 e 0009 acrescentam as rotinas integradas e a versão das sessões; a 0010 cria a condição persistida de proprietário protegido. Elas devem ser aplicadas antes de iniciar esta versão. Faça `npm run backup` antes de aplicar a 0010 no banco da instituição.
5. Em uma instalação nova, execute `npm run create:admin -- --email admin@ceet.edu.br --name "Administrador Geral"` diretamente no terminal. A senha será solicitada com entrada oculta (sem eco, senha nunca em argumentos, variáveis de ambiente ou logs). O script usa o mesmo hash bcrypt do sistema, não altera contas existentes e, ao final, valida o login e o acesso à rota exclusiva de `ADMIN`. Para instalações existentes, use a conta já cadastrada.
6. Para desenvolvimento, execute `npm run dev` e abra `http://localhost:3000`.
7. Para uso da compilação, execute `npm run build` e depois `npm start`.

O comando `npm start` serve os arquivos compilados e a API Express. O projeto também mantém o adaptador `api/index.ts` e a configuração da Vercel. A compilação foi testada localmente; não foi feita publicação em hospedagem.

### Proprietário protegido (OWNER)

O OWNER é a conta ADMIN existente `admin@ceet.edu.br`, marcada no banco por `users.is_owner`. O login, a tela, o e-mail, a senha, o hash bcrypt, o JWT e as sessões **não mudam**: o proprietário entra exatamente como antes. A migration 0010 associa a conta somente quando há uma única correspondência inequívoca (ADMIN ativo, e-mail institucional e senha em hash); caso contrário termina com aviso e não altera ninguém.

O OWNER pode criar e autorizar administradores, gerenciar usuários e permissões, redefinir senhas de administradores e administrar configurações e segurança. Um ADMIN comum mantém as permissões administrativas normais, mas não altera, desativa, exclui nem redefine a senha do OWNER, não muda a condição de proprietário e não promove ninguém a OWNER. O índice parcial `users_single_owner_uidx` garante no banco que exista no máximo um proprietário, e as rotas administrativas gravam a tentativa bloqueada na auditoria. A reversão está em `db/migrations/0010_owner_principal_down.sql`.

Para validar em banco descartável com as migrações aplicadas: `CEET_TEST_DATABASE_URL=... CEET_ALLOW_DB_TESTS=1 npm run test:owner`.

### Atualizar uma instalação existente

Faça uma cópia completa do banco e dos anexos antes de atualizar. A exportação antiga pela tela não incluía o conteúdo dos arquivos. Mantenha as credenciais no ambiente de destino, instale as dependências, aplique as migrações e compile a nova versão.

Saldos históricos que já estiverem diferentes da soma dos lotes não são corrigidos por suposição. Use **Inventário Físico**, confira as quantidades por lote e registre a situação real. Saídas com divergência são recusadas até essa conferência.

## O que mudou

- Entradas e saídas mantêm produto e lotes na mesma transação. A baixa automática registra os lotes realmente usados e recusa lotes inexistentes ou saldo utilizável insuficiente.
- Lotes vencidos ficam bloqueados no uso normal. A exceção precisa ser marcada no cadastro como material exclusivo para simulação.
- Inventário por lote, proteção contra contagem negativa e aviso quando o estoque muda durante a contagem.
- Finalização de aula com conferência de consumo e retorno. Consumo, lotes e situação da aula são gravados juntos; uma aula finalizada não pode ser consumida outra vez.
- Empréstimos para alunos ou professores, confirmação de recebimento, devolução parcial, conservação por equipamento e ocorrência automática de dano.
- Inativação de material preserva os lotes e o histórico. A reativação fica em **Rotinas e planejamento > Materiais inativos**.
- Relatórios com período aplicado, folha de conferência, PDF dos materiais da aula e identificação de emissão nas exportações.
- Contadores mensais corrigidos, regra única de compra e avisos atualizados com o prazo configurado.
- Técnico pode registrar manutenção; a configuração institucional e o backup ficam restritos ao administrador.
- Referências de fotos e documentos são preservadas ao editar registros; endereços temporários do navegador não substituem as referências originais.

## Novas rotinas

Acesse **Rotinas e planejamento** para:

| Rotina | Uso |
| --- | --- |
| Alunos | Cadastrar, editar, ativar e inativar estudantes. |
| Importar planilha | Importar materiais, patrimônio e alunos, com modelo, prévia e tratamento de duplicidades. Até 500 linhas por lote de importação. |
| Kits por aula | Guardar modelos de materiais e calcular insumos conforme o número de alunos. Equipamentos são identificados individualmente. |
| Reservas | Reservar locais e equipamentos por horário e recusar conflitos com aulas, reservas e empréstimos. |
| Pedidos e cotações | Registrar solicitação, cotações, aprovação, pedido e recebimento parcial ou total. O recebimento atualiza o estoque. |
| Manutenção recorrente | Definir periodicidade, gerar ordens vencidas e evitar duplicar uma ordem ainda aberta. |
| Estoque por local | Consultar lotes, valores registrados e transferir materiais entre locais sem alterar o saldo total. |
| Consumo e custos | Consultar consumo por turma, disciplina e período, usando o custo dos lotes registrados. |
| Avisos | Acompanhar falta de material, vencimento, devoluções atrasadas e manutenção pendente. |
| Leitor e etiquetas | Localizar por QR ou código de barras, usar a câmera e imprimir etiquetas QR. |

Ao criar uma aula, selecione um kit no formulário. Ao realizar um empréstimo, use **Termo / PDF** para emitir o comprovante com os itens e as devoluções registradas. A confirmação por nome/data e a impressão não são uma assinatura digital certificada.

Valores antigos sem preço registrado não têm custo completo reconstruído. O painel identifica o valor registrado, sem inventar preços. Os estoques ficam separados por localização dos lotes; a reserva de locais e equipamentos não é uma promessa de disponibilidade futura de insumos.

## Backup completo

A tela de configurações monta uma cópia JSON com cadastros e anexos. Os arquivos são transferidos em blocos, verificados por SHA-256 e restaurados na mesma transação dos dados. Cópias incompletas ou corrompidas são recusadas antes de substituir os registros. Após restaurar, todos precisam entrar novamente.

Para bases grandes, use a cópia local, evitando limites de requisição da hospedagem:

```sh
npm run backup
npm run restore -- backups/ceet_complete_DATA.json.gz --confirm-restore
```

O backup local gera JSON compactado com os anexos. A retenção remove apenas cópias `ceet_complete_*.json.gz` antigas dentro de `backups/`, conforme os dias configurados. A restauração substitui o banco definido em `DATABASE_URL` e deve ser usada apenas no destino correto.

A interface aceita até 3 MB de metadados cadastrais por sessão de restauração, além dos anexos enviados em blocos. Para um volume maior, use o comando local. O conteúdo dos arquivos ainda ocupa memória durante a montagem da cópia; planeje recursos para acervos grandes.

## E-mail e recorrência

O envio por e-mail vem desativado. Preencha `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` e, se necessário, `SMTP_USER` e `SMTP_PASSWORD`. Ative os perfis destinatários na tela **Avisos**. O resumo é enviado no máximo uma vez por dia por usuário. Falhas ficam registradas em `notification_deliveries`.

Para execução automática, configure um agendador na hospedagem para chamar `POST /api/v1/jobs/run`, com `Authorization: Bearer <JOBS_TOKEN>`. Use um token aleatório de pelo menos 32 caracteres e indique em `JOBS_USER_ID` o ID de um administrador ativo. O processamento gera as manutenções vencidas e, se ativado, envia os resumos.

Nenhum servidor SMTP, agendamento externo ou envio real foi configurado durante esta atualização.

## Acompanhamento de tela no suporte

O solicitante escolhe a tela ou janela que deseja compartilhar. O técnico autorizado acompanha a imagem por WebRTC e pode encerrar o acompanhamento. Não há controle de mouse ou teclado do computador do solicitante.

O navegador exige HTTPS, exceto em localhost. Em redes diferentes, configure servidores STUN/TURN em `RTC_ICE_SERVERS`, em formato JSON de `RTCIceServer[]`. Sem TURN adequado, firewalls e NAT podem impedir a conexão. A câmera também depende de permissão do navegador. A autorização e a sinalização foram testadas; a transmissão real entre computadores não foi homologada neste ambiente.

## Celular e aplicativo instalável

A interface inclui manifesto, ícones e cache da estrutura para instalação pelo navegador. Consultas ao banco e gravações exigem conexão. Entradas, saídas e devoluções não são enfileiradas sem internet. O cache não armazena respostas da API nem anexos e é limpo no encerramento da sessão.

## Verificação

```sh
npm run lint
npm test
npm run build
```

Os testes de integração usam um PostgreSQL descartável, com as migrações já aplicadas. Configure `CEET_TEST_DATABASE_URL` e `CEET_ALLOW_DB_TESTS=1` no ambiente e execute `npm run test:integration`. Essa URL não deve apontar para o banco da instituição. A suíte bloqueia a execução quando a URL de teste é igual à URL normal configurada.

Veja `docs/VALIDACAO.md` e `docs/ALTERACOES.md`. A suíte histórica foi mantida para consulta em `tests/`; `test:legacy` conserva o comando anterior, cujas expectativas podem não corresponder às novas regras de inativação, contagem e backup.

Os testes de formulário podem ser executados com `npm run test:ui`, usando `CEET_UI_BASE_URL` para uma instância local com a base descartável e as contas da suíte de integração. Eles não devem ser usados contra a instalação da instituição.


## Revisão de dezembro de 2026

Antes de publicar esta revisão, faça backup do banco Neon e aplique `db/migrations/0011_stock_entry_edit_trace.sql`. A edição de entradas exige as colunas de rastreio dessa migração. Execute lint, testes e build com Node compatível com `engines` em `package.json`.

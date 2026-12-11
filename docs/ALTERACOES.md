# Alterações da versão 2.0

A atualização implementa as correções e evoluções apontadas no relatório de 18/11/2026.

## Correções prioritárias

1. Saídas normais, consumo das aulas e inventário mantêm os saldos do produto e dos lotes coerentes.
2. O texto “FEFO/FIFO Automático” não é tratado como número de lote. Um lote inexistente é recusado.
3. Vencidos são bloqueados no uso normal. A exceção de simulação é explícita no cadastro.
4. A cópia completa inclui anexos, verifica integridade e tem transporte por blocos. A restauração é transacional e encerra as sessões antigas.
5. A exclusão comum passa a inativar o material. Histórico e lotes ficam preservados.
6. A devolução é registrada por item, com quantidade, conservação, devolução parcial e ocorrência de dano.

## Funções concluídas

- Filtros de período, folha de conferência, emissão da relação da aula e identificação nas exportações.
- Formulário de conferência do consumo e retorno da aula.
- Cadastro de alunos e seleção correta do destinatário do empréstimo.
- Indicadores mensais e regra única de sugestão de compra.
- Alertas pelo prazo configurado, após alterações e na atualização periódica.
- Permissões de manutenção para técnico e administração institucional restrita ao administrador.
- Etiquetas QR, pesquisa e leitura pela câmera.
- Componente de acompanhamento de tela com autorização e sinalização, dependente da configuração de rede para uso entre computadores.

## Novas rotinas

Importação com prévia, kits de aula, reservas de locais e equipamentos, termo de responsabilidade, pedidos/cotações/recebimento, planos recorrentes de manutenção, posição por local, transferências e consultas de consumo/custo. Avisos por e-mail e execução recorrente têm código e configuração, sem credenciais reais incluídas.

## Banco e código

- Migrações incrementais 0008 e 0009; esquema Drizzle e snapshots atualizados.
- Valores e locais nos lotes, confirmação e eventos de devolução nos empréstimos.
- Registros das rotinas, sessões de restauração e histórico de envio de avisos.
- Estado de cada requisição isolado para que requisições simultâneas não compartilhem alterações pendentes do cache.
- Compilação de produção, aplicativo instalável e scripts de backup/restauração local.

## Limites de entrega

Não foram alterados dados da instituição nem feita publicação. SMTP e agendamento precisam ser configurados no destino. Transmissão de tela entre computadores, leitura por câmera real e instalação em dispositivos precisam de homologação no ambiente de uso. A estrutura pode abrir sem conexão, mas os dados e as movimentações exigem internet.

## Ajustes solicitados — dezembro de 2026

- Entrada de estoque: consulta das entradas registradas e edição de fornecedor, nota fiscal, observações, itens, quantidades, lotes, datas, local e custo. A correção preserva os movimentos originais e registra ajustes auditáveis. Reduções são limitadas ao saldo disponível; alterações de lote que afetem rastreabilidade de consumo posterior são bloqueadas.
- “Aulas Práticas” foi renomeado para “Reserva de Laboratório” nas áreas visíveis da navegação, cadastro de turmas, tela e movimentação.
- A opção de Manutenção foi retirada do menu, do painel e das rotinas visíveis. As tabelas e registros históricos de manutenção permanecem preservados no banco.
- Migração 0011 adiciona vínculos de movimentação com o lote e com a entrada, incluindo preenchimento retroativo apenas quando a correspondência é inequívoca.

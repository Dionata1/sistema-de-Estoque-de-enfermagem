# Validação da versão 2.0

Data: 18/11/2026. Execução em ambiente isolado, com PostgreSQL descartável e dados fictícios. Não foram usados o banco ou as credenciais da instituição.

| Verificação | Resultado |
| --- | --- |
| TypeScript: npm run lint | Aprovado, sem erros |
| Compilação: npm run build | Aprovada: interface, API e arquivos do aplicativo instalável |
| Migrações 0000 a 0009 em banco vazio | Aplicadas com sucesso |
| Regras e integração com PostgreSQL/API | 37 testes aprovados, zero falhas |
| Formulários em DOM com API e banco reais de teste | 9 testes aprovados, zero falhas |

Total informado pelo executor: **46 testes, zero falhas**. Os números incluem os testes que agrupam as verificações de cada fluxo. O registro da execução está em RESULTADO_TESTES.txt.

## Cobertura principal

Entradas com lote, preço e local; FEFO/FIFO; vencidos; lote inexistente; concorrência entre retiradas; inventário e contagem obsoleta; consumo da aula e bloqueio de finalização repetida; empréstimos e devolução parcial; danos; conflito de reservas; transferências; importação com duplicidades e validação; aprovação e recebimento parcial da compra; recorrência sem duplicar ordem; login e permissões; preservação do histórico na inativação; cópia com anexos, conteúdo corrompido e restauração por blocos; encerramento de sessões após restauração; autorização da sinalização de tela.

Nos formulários foram exercitados: onze rotinas, importação real de alunos por CSV com cabeçalhos acentuados, criação de kit e aplicação na aula, inventário por lote, relatório para impressão com identificação, geração de QR e abertura/fechamento do menu para celular.

## Limites observados

- Os testes de formulário usam um DOM simulado. A inspeção visual em navegador real não foi concluída neste ambiente.
- Câmera real, conexão WebRTC entre computadores, instalação do aplicativo em dispositivos e entrega de e-mails não foram homologadas. Exigem equipamentos, permissões e serviços do destino.
- O build emitiu aviso sobre o tamanho do JavaScript principal, aproximadamente 2 MB antes de compressão. O aviso não impediu a compilação.
- Não houve publicação nem aplicação das migrações no ambiente da instituição.
- A suíte histórica não foi usada como critério de aprovação, pois contém expectativas anteriores às novas regras de inventário, inativação e backup.


## Ajustes de dezembro de 2026

Esta revisão adiciona a migração 0011 e a edição transacional de entradas. A validação automatizada desta revisão ainda está pendente; não reutilize os resultados de 18/11/2026 como evidência de aprovação destas mudanças. Antes de produção, instalar dependências com a versão de Node exigida pelo projeto, executar lint/testes/build e aplicar a migração 0011 após backup confirmado do banco. Entradas históricas sem vínculo inequívoco de lote/movimentação serão exibidas, mas a edição será bloqueada para não corromper a rastreabilidade.

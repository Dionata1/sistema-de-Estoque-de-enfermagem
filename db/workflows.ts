import { getPool } from "./index";
import {
  withTransaction,
  insertNewRow,
  registerEntryTx,
  debitProductLots,
} from "./ceetStore";
import {
  domainError,
  integerQuantity,
  assertDate,
  businessDay,
  overlaps,
} from "../shared/stockRules";
import type { User } from "../src/types";

export type Actor = Pick<User, "id" | "name" | "role">;
export async function transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return withTransaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(742710)");
    return fn(tx);
  });
}
export function allowed(actor: Actor, roles: string[]) {
  if (!roles.includes(actor.role))
    domainError("Acesso não permitido para este perfil.", "FORBIDDEN", 403);
}
export async function audit(
  tx: any,
  actor: Actor,
  action: string,
  entity: string,
  id: number | string,
  details: string,
) {
  await insertNewRow(
    "audit_logs",
    {
      user_id: actor.id,
      user_name: actor.name,
      user_role: actor.role,
      ip: "",
      action,
      entity,
      entity_id: String(id),
      details,
      result: "SUCESSO",
      created_at: new Date().toISOString(),
    },
    tx,
  );
}
const activeReservation = (r: any) =>
  !["Cancelada", "Concluída"].includes(r.status);
const resources = (d: any) => (d.patrimony_ids || []).map(Number);
export async function assertAvailable(
  tx: any,
  data: {
    location_id?: number;
    patrimony_ids?: number[];
    starts_at: string;
    ends_at: string;
  },
  ignore: { lessonId?: number; recordId?: number; loanId?: number } = {},
) {
  if (
    !data.starts_at ||
    !data.ends_at ||
    !Number.isFinite(Date.parse(data.starts_at)) ||
    !Number.isFinite(Date.parse(data.ends_at)) ||
    data.starts_at >= data.ends_at
  )
    domainError("Informe início e fim válidos para a reserva.");
  const ids = resources(data);
  const reservations = (
    await tx.query(
      "SELECT * FROM operation_records WHERE kind='reservation' AND status NOT IN ('Cancelada','Concluída')",
    )
  ).rows;
  for (const r of reservations) {
    if (Number(r.id) === ignore.recordId) continue;
    if (
      overlaps(
        data.starts_at,
        data.ends_at,
        r.data.starts_at,
        r.data.ends_at,
      ) &&
      ((data.location_id &&
        Number(data.location_id) === Number(r.data.location_id)) ||
        ids.some((id) => resources(r.data).includes(id)))
    )
      domainError(
        `Conflito com a reserva: ${r.title}.`,
        "RESOURCE_CONFLICT",
        409,
      );
  }
  const lessons = (
    await tx.query(
      "SELECT * FROM lessons WHERE status NOT IN ('CANCELADA','FINALIZADA')",
    )
  ).rows;
  for (const l of lessons) {
    if (Number(l.id) === ignore.lessonId) continue;
    const start = new Date(
      l.date.slice(0, 10) + "T" + l.start_time.slice(0, 5) + ":00-03:00",
    ).toISOString();
    const end = new Date(
      l.date.slice(0, 10) + "T" + l.end_time.slice(0, 5) + ":00-03:00",
    ).toISOString();
    const itemIds = (l.items || [])
      .filter((i: any) => i.is_patrimony)
      .map((i: any) => Number(i.patrimony_id));
    if (
      overlaps(data.starts_at, data.ends_at, start, end) &&
      ((data.location_id &&
        Number(data.location_id) === Number(l.location_id)) ||
        ids.some((id) => itemIds.includes(id)))
    )
      domainError(`Conflito com a aula: ${l.title}.`, "RESOURCE_CONFLICT", 409);
  }
  const loans = (
    await tx.query(
      "SELECT * FROM loans WHERE status NOT IN ('Devolvido','Cancelado')",
    )
  ).rows;
  for (const l of loans) {
    if (Number(l.id) === ignore.loanId) continue;
    const end = new Date(
      String(l.expected_return_date).slice(0, 10) + "T23:59:59-03:00",
    ).toISOString();
    if (
      overlaps(data.starts_at, data.ends_at, l.loan_date, end) &&
      (l.items || []).some(
        (i: any) =>
          ids.includes(Number(i.patrimony_id)) &&
          Number(i.returned_quantity || 0) < Number(i.quantity),
      )
    )
      domainError(
        "Equipamento emprestado no período.",
        "RESOURCE_CONFLICT",
        409,
      );
  }
  const ignoredLoan = ignore.loanId ? loans.find((l: any) => Number(l.id) === ignore.loanId) : null;
  const ignoredLoanAssets = new Set<number>((ignoredLoan?.items || []).map((i: any) => Number(i.patrimony_id)));
  for (const id of ids) {
    const pat = (
      await tx.query("SELECT * FROM patrimonies WHERE id=$1 FOR UPDATE", [id])
    ).rows[0];
    if (!pat || (!["Disponível", "Reservado"].includes(pat.status) && !ignoredLoanAssets.has(Number(id))))
      domainError(
        "Equipamento indisponível, em manutenção ou emprestado.",
        "RESOURCE_UNAVAILABLE",
        409,
      );
  }
}

export async function saveLesson(actor: Actor, body: any, id?: number) {
  allowed(actor, ["ADMIN", "ESTOQUE", "PROFESSOR", "COORDENACAO"]);
  return transaction(async (tx) => {
    const old = id
      ? (await tx.query("SELECT * FROM lessons WHERE id=$1 FOR UPDATE", [id]))
          .rows[0]
      : null;
    if (id && !old) domainError("Aula não encontrada.", "NOT_FOUND", 404);
    if (
      old &&
      actor.role === "PROFESSOR" &&
      Number(old.teacher_id) !== actor.id
    )
      domainError("Você pode alterar apenas suas aulas.", "FORBIDDEN", 403);
    if (old?.status === "FINALIZADA")
      domainError(
        "Aula finalizada não pode ser reaberta ou consumida novamente.",
        "ALREADY_FINALIZED",
        409,
      );
    const data = { ...old, ...body };
    for (const field of ["title", "subject", "date", "start_time", "end_time"])
      if (!String(data[field] || "").trim())
        domainError("Preencha título, disciplina, data e horários.");
    const day = assertDate(data.date);
    if (
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.start_time) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.end_time) ||
      data.start_time >= data.end_time
    )
      domainError("Horário de término deve ser posterior ao início.");
    const statuses = [
      "PLANEJADA",
      "AGENDADA",
      "EM_PREPARACAO",
      "MATERIAIS_SEPARADOS",
      "EM_ANDAMENTO",
      "REALIZADA",
      "FINALIZADA",
      "CANCELADA",
    ];
    if (!statuses.includes(data.status))
      domainError("Situação de aula inválida.");
    if (!Array.isArray(data.items)) domainError("Informe os itens da aula.");
    const teacherId =
      actor.role === "PROFESSOR"
        ? actor.id
        : Number(data.teacher_id || actor.id);
    if (
      !(
        await tx.query(
          "SELECT id FROM users WHERE id=$1 AND active=true AND status='Ativo'",
          [teacherId],
        )
      ).rows.length
    )
      domainError("Professor inválido.");
    if (
      !(
        await tx.query(
          "SELECT id FROM class_groups WHERE id=$1 AND status='Ativo'",
          [data.class_id],
        )
      ).rows.length
    )
      domainError("Turma inválida.");
    if (
      !(
        await tx.query("SELECT id FROM locations WHERE id=$1 AND active=true", [
          data.location_id,
        ])
      ).rows.length
    )
      domainError("Local inválido.");
    const itemKeys = data.items.map((i: any) =>
      i.is_patrimony ? "a:" + i.patrimony_id : "p:" + i.product_id,
    );
    if (new Set(itemKeys).size !== itemKeys.length)
      domainError("Material ou equipamento repetido na aula.");
    const items = [];
    for (const [index, item] of data.items.entries()) {
      const isPat = !!item.is_patrimony;
      if (
        !(
          await tx.query(
            `SELECT id FROM ${isPat ? "patrimonies" : "products"} WHERE id=$1`,
            [isPat ? item.patrimony_id : item.product_id],
          )
        ).rows.length
      )
        domainError("Um dos materiais ou equipamentos não existe.");
      const planned = integerQuantity(item.planned_quantity);
      if (isPat && planned !== 1)
        domainError("Cada código patrimonial representa um equipamento.");
      const consumed = integerQuantity(item.consumed_quantity ?? 0, true),
        returned = integerQuantity(item.returned_quantity ?? 0, true);
      if (
        consumed > planned ||
        returned > planned ||
        (!isPat && consumed + returned > planned)
      )
        domainError("Consumo/devolução maior que a quantidade planejada.");
      items.push({
        id: index + 1,
        is_patrimony: isPat,
        product_id: isPat ? undefined : Number(item.product_id),
        patrimony_id: isPat ? Number(item.patrimony_id) : undefined,
        planned_quantity: planned,
        consumed_quantity: consumed,
        returned_quantity: returned,
      });
    }
    if (!["CANCELADA", "FINALIZADA"].includes(data.status))
      await assertAvailable(
        tx,
        {
          location_id: Number(data.location_id),
          patrimony_ids: items
            .filter((i) => i.is_patrimony)
            .map((i) => i.patrimony_id!),
          starts_at: new Date(
            day + "T" + data.start_time.slice(0, 5) + ":00-03:00",
          ).toISOString(),
          ends_at: new Date(
            day + "T" + data.end_time.slice(0, 5) + ":00-03:00",
          ).toISOString(),
        },
        { lessonId: id },
      );
    let saved = old;
    const columns = {
      title: String(data.title).trim(),
      subject: String(data.subject).trim(),
      class_id: Number(data.class_id),
      teacher_id: teacherId,
      location_id: Number(data.location_id),
      date: day,
      start_time: data.start_time.slice(0, 5),
      end_time: data.end_time.slice(0, 5),
      students_count: data.students_count
        ? integerQuantity(data.students_count)
        : null,
      status: data.status,
      observations: String(data.observations || ""),
      items,
      created_at: old?.created_at || new Date().toISOString(),
    };
    if (!old) {
      if (data.status === "FINALIZADA")
        domainError("Cadastre a aula antes de finalizá-la.");
      saved = await insertNewRow("lessons", columns, tx);
    } else {
      if (data.status === "FINALIZADA") {
        if (!Array.isArray(body.items))
          domainError(
            "Confira o consumo e a devolução de cada item antes de finalizar.",
            "LESSON_COUNTS_REQUIRED",
          );
        if (
          items.some(
            (i) =>
              !i.is_patrimony &&
              i.consumed_quantity + i.returned_quantity !== i.planned_quantity,
          )
        )
          domainError(
            "O consumo e o retorno devem fechar a quantidade planejada de cada material.",
          );
        const settings = (
          await tx.query("SELECT fifo_mode FROM settings WHERE id=1")
        ).rows[0];
        for (const item of items) {
          if (!item.is_patrimony && item.consumed_quantity) {
            const used = await debitProductLots(tx, {
              product_id: item.product_id!,
              quantity: item.consumed_quantity,
              fifo: !!settings?.fifo_mode,
              user: actor,
              reason: `Consumo em Aula Prática #${id}: ${columns.title}`,
            });
            (item as any).batch_allocations = used.allocations;
          }
          if (
            item.is_patrimony &&
            item.returned_quantity < item.planned_quantity
          )
            domainError(
              "Registre a devolução dos equipamentos ou uma ocorrência antes de finalizar.",
            );
        }
      }
      const entries = Object.entries(columns).filter(
        ([key]) => key !== "created_at",
      );
      saved = (
        await tx.query(
          `UPDATE lessons SET ${entries.map(([key], i) => '"' + key + '"=$' + (i + 1)).join(",")} WHERE id=$${entries.length + 1} RETURNING *`,
          [
            ...entries.map(([key, value]) =>
              key === "items" ? JSON.stringify(value) : value,
            ),
            id,
          ],
        )
      ).rows[0];
    }
    await audit(
      tx,
      actor,
      "SALVAR_AULA",
      "Aula",
      saved.id,
      `${saved.title}: ${saved.status}`,
    );
    return saved;
  });
}

export async function createLoan(actor: Actor, body: any) {
  allowed(actor, ["ADMIN", "ESTOQUE"]);
  return transaction(async (tx) => {
    const studentId = body.student_id ? Number(body.student_id) : null,
      teacherId = body.teacher_id ? Number(body.teacher_id) : null;
    if (!!studentId === !!teacherId)
      domainError("Selecione um aluno ou professor.");
    if (
      studentId &&
      !(
        await tx.query(
          "SELECT id FROM students WHERE id=$1 AND status='Ativo'",
          [studentId],
        )
      ).rows.length
    )
      domainError("Aluno inativo ou não encontrado.");
    if (
      teacherId &&
      !(
        await tx.query(
          "SELECT id FROM users WHERE id=$1 AND active=true AND status='Ativo'",
          [teacherId],
        )
      ).rows.length
    )
      domainError("Professor inativo ou não encontrado.");
    const deadline = assertDate(body.expected_return_date, "Devolução");
    if (deadline < businessDay())
      domainError("Prazo de devolução anterior à retirada.");
    if (!Array.isArray(body.items) || !body.items.length)
      domainError("Selecione equipamentos.");
    const ids = body.items.map((i: any) => Number(i.patrimony_id));
    if (new Set(ids).size !== ids.length) domainError("Equipamento repetido.");
    const now = new Date().toISOString();
    await assertAvailable(tx, {
      patrimony_ids: ids,
      starts_at: now,
      ends_at: new Date(deadline + "T23:59:59-03:00").toISOString(),
    });
    const acknowledgement = body.acknowledgement;
    if (
      !acknowledgement?.accepted ||
      !String(acknowledgement.name || "").trim()
    )
      domainError("Confirme o recebimento e informe o nome do responsável.");
    const items = [];
    for (const [index, id] of ids.entries()) {
      const pat = (
        await tx.query("SELECT * FROM patrimonies WHERE id=$1 FOR UPDATE", [id])
      ).rows[0];
      await tx.query(
        "UPDATE patrimonies SET status='Emprestado',updated_at=$1 WHERE id=$2",
        [now, id],
      );
      items.push({
        id: index + 1,
        patrimony_id: id,
        is_patrimony: true,
        quantity: 1,
        returned_quantity: 0,
        status: "Ativo",
        condition_out: pat.condition,
      });
    }
    const seq = (await tx.query("SELECT nextval('loans_code_seq') AS n"))
      .rows[0].n;
    const loan = await insertNewRow(
      "loans",
      {
        loan_code: "EMP-" + String(seq).padStart(6, "0"),
        student_id: studentId,
        teacher_id: teacherId,
        class_id: body.class_id || null,
        responsible_id: actor.id,
        loan_date: now,
        expected_return_date: deadline,
        status: "Ativo",
        observations: String(body.observations || ""),
        items,
        acknowledgement: {
          name: String(acknowledgement.name).trim(),
          accepted_at: now,
          recorded_by: actor.id,
        },
        return_events: [],
        created_at: now,
      },
      tx,
    );
    await audit(
      tx,
      actor,
      "REALIZAR_EMPRESTIMO",
      "Empréstimo",
      Number(loan!.id),
      String(loan!.loan_code),
    );
    return loan;
  });
}

export async function updateLoan(actor: Actor, id: number, body: any) {
  allowed(actor, ["ADMIN", "ESTOQUE"]);
  return transaction(async (tx) => {
    const loan = (await tx.query("SELECT * FROM loans WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!loan) domainError("Empréstimo não encontrado.", "NOT_FOUND", 404);
    if (["Devolvido", "Cancelado"].includes(loan.status)) domainError("Empréstimos encerrados não podem ser editados.", "LOAN_CLOSED", 409);
    if ((loan.return_events || []).length || (loan.items || []).some((i: any) => Number(i.returned_quantity || 0) > 0))
      domainError("Este empréstimo já possui devolução registrada. Edite somente antes da primeira devolução para preservar o histórico.", "LOAN_HAS_RETURNS", 409);

    const studentId = body.student_id !== undefined ? (body.student_id ? Number(body.student_id) : null) : loan.student_id;
    const teacherId = body.teacher_id !== undefined ? (body.teacher_id ? Number(body.teacher_id) : null) : loan.teacher_id;
    if (!!studentId === !!teacherId) domainError("Selecione exatamente um aluno ou professor.");
    if (studentId && !(await tx.query("SELECT id FROM students WHERE id=$1 AND status='Ativo'", [studentId])).rows.length)
      domainError("Aluno inativo ou não encontrado.");
    if (teacherId && !(await tx.query("SELECT id FROM users WHERE id=$1 AND active=true AND status='Ativo'", [teacherId])).rows.length)
      domainError("Professor inativo ou não encontrado.");

    const deadline = body.expected_return_date !== undefined ? assertDate(body.expected_return_date, "Devolução") : String(loan.expected_return_date).slice(0, 10);
    if (deadline < businessDay()) domainError("Prazo de devolução anterior à data atual.");
    const oldItems = Array.isArray(loan.items) ? loan.items : [];
    const requested = body.items !== undefined ? body.items : oldItems.map((i: any) => ({ patrimony_id: i.patrimony_id }));
    if (!Array.isArray(requested) || !requested.length) domainError("O empréstimo precisa manter ao menos um patrimônio.");
    const ids = requested.map((i: any) => Number(i.patrimony_id));
    if (ids.some((n: number) => !Number.isInteger(n) || n <= 0) || new Set(ids).size !== ids.length)
      domainError("Selecione patrimônios válidos, sem repetição.");

    const oldByPat = new Map<number, any>(oldItems.map((i: any) => [Number(i.patrimony_id), i] as [number, any]));
    const now = new Date().toISOString();
    await assertAvailable(tx, {
      patrimony_ids: ids,
      starts_at: now,
      ends_at: new Date(deadline + "T23:59:59-03:00").toISOString(),
    }, { loanId: id });
    const nextClassId = body.class_id !== undefined ? (body.class_id ? Number(body.class_id) : null) : loan.class_id;
    if (nextClassId && !(await tx.query("SELECT id FROM class_groups WHERE id=$1", [nextClassId])).rows.length)
      domainError("Turma não encontrada.");
    const nextItems: any[] = [];
    for (const [index, assetId] of ids.entries()) {
      const pat = (await tx.query("SELECT * FROM patrimonies WHERE id=$1 FOR UPDATE", [assetId])).rows[0];
      if (!pat) domainError("Patrimônio não encontrado.");
      const existing: any = oldByPat.get(assetId);
      if (!existing && !["Disponível", "Reservado"].includes(pat.status))
        domainError(`O patrimônio ${pat.patrimony_code || assetId} não está disponível para inclusão.`, "RESOURCE_CONFLICT", 409);
      if (!existing) {
        await tx.query("UPDATE patrimonies SET status='Emprestado',updated_at=$1 WHERE id=$2", [now, assetId]);
      }
      nextItems.push(existing ? { ...existing } : {
        id: Math.max(0, ...oldItems.map((i: any) => Number(i.id) || 0)) + index + 1,
        patrimony_id: assetId, is_patrimony: true, quantity: 1, returned_quantity: 0,
        status: "Ativo", condition_out: pat.condition,
      });
    }
    const retained = new Set(ids);
    for (const old of oldItems) {
      const assetId = Number(old.patrimony_id);
      if (!retained.has(assetId)) {
        await tx.query("UPDATE patrimonies SET status='Disponível',updated_at=$1 WHERE id=$2 AND status='Emprestado'", [now, assetId]);
      }
    }
    const updated = (await tx.query(
      "UPDATE loans SET student_id=$1,teacher_id=$2,class_id=$3,expected_return_date=$4,observations=$5,items=$6 WHERE id=$7 RETURNING *",
      [studentId, teacherId, nextClassId,
       deadline, body.observations !== undefined ? String(body.observations || "") : loan.observations,
       JSON.stringify(nextItems), id],
    )).rows[0];
    await audit(tx, actor, "EDITAR_EMPRESTIMO", "Empréstimo", id, `Empréstimo ${loan.loan_code} atualizado antes da primeira devolução.`);
    return updated;
  });
}

export async function returnLoan(actor: Actor, id: number, body: any) {
  allowed(actor, ["ADMIN", "ESTOQUE"]);
  return transaction(async (tx) => {
    const loan = (
      await tx.query("SELECT * FROM loans WHERE id=$1 FOR UPDATE", [id])
    ).rows[0];
    if (!loan) domainError("Empréstimo não encontrado.", "NOT_FOUND", 404);
    if (["Devolvido", "Cancelado"].includes(loan.status))
      domainError("Este empréstimo já foi encerrado.", "ALREADY_RETURNED", 409);
    const returns = body.returns;
    if (!Array.isArray(returns) || !returns.length)
      domainError("Informe os itens devolvidos.");
    if (
      new Set(returns.map((r: any) => Number(r.item_id))).size !==
      returns.length
    )
      domainError("Item repetido na devolução.");
    const now = new Date().toISOString();
    for (const r of returns) {
      const item = loan.items.find(
        (i: any) => Number(i.id) === Number(r.item_id),
      );
      if (!item) domainError("Item não pertence ao empréstimo.");
      const qty = integerQuantity(r.quantity);
      if (Number(item.returned_quantity || 0) + qty > Number(item.quantity))
        domainError("Devolução maior que a quantidade pendente.");
      const condition = String(r.condition || "Bom");
      if (
        ![
          "Novo",
          "Excelente",
          "Bom",
          "Regular",
          "Danificado",
          "Inservível",
        ].includes(condition)
      )
        domainError("Conservação inválida.");
      if (
        ["Danificado", "Inservível"].includes(condition) &&
        !String(r.notes || "").trim()
      )
        domainError("Descreva o dano encontrado.");
      item.returned_quantity = Number(item.returned_quantity || 0) + qty;
      item.status = "Devolvido";
      item.condition_in = condition;
      await tx.query(
        "UPDATE patrimonies SET status=$1,condition=$2,updated_at=$3 WHERE id=$4",
        [
          ["Danificado", "Inservível"].includes(condition)
            ? "Indisponível"
            : "Disponível",
          condition,
          now,
          item.patrimony_id,
        ],
      );
      if (["Danificado", "Inservível"].includes(condition)) {
        const seq = (
          await tx.query("SELECT nextval('occurrences_code_seq') AS n")
        ).rows[0].n;
        await insertNewRow(
          "occurrences",
          {
            occurrence_code: "OCO-" + String(seq).padStart(6, "0"),
            type: "Dano",
            title: "Dano na devolução " + loan.loan_code,
            description: String(r.notes),
            reported_by_id: actor.id,
            severity: "Média",
            status: "ABERTA",
            patrimony_id: item.patrimony_id,
            loan_id: id,
            created_at: now,
            updated_at: now,
          },
          tx,
        );
      }
    }
    const done = loan.items.every(
      (i: any) => Number(i.returned_quantity) >= Number(i.quantity),
    );
    const events = [
      ...(loan.return_events || []),
      { date: now, user_id: actor.id, user_name: actor.name, items: returns },
    ];
    const updated = (
      await tx.query(
        "UPDATE loans SET items=$1,status=$2,actual_return_date=$3,return_events=$4 WHERE id=$5 RETURNING *",
        [
          JSON.stringify(loan.items),
          done ? "Devolvido" : "Devolução parcial",
          done ? now : null,
          JSON.stringify(events),
          id,
        ],
      )
    ).rows[0];
    await audit(
      tx,
      actor,
      "DEVOLVER_EMPRESTIMO",
      "Empréstimo",
      id,
      done ? "Devolução total" : "Devolução parcial",
    );
    return updated;
  });
}

export const recordKinds = [
  "kit",
  "reservation",
  "purchase",
  "maintenance_plan",
  "notification_settings",
] as const;
export async function listRecords(actor: Actor, kind: string) {
  if (!(recordKinds as readonly string[]).includes(kind))
    domainError("Tipo inválido.");
  allowed(
    actor,
    kind === "notification_settings"
      ? ["ADMIN"]
      : ["ADMIN", "ESTOQUE", "PROFESSOR", "COORDENACAO", "TECNICO"],
  );
  return (
    await getPool().query(
      "SELECT * FROM operation_records WHERE kind=$1 ORDER BY id DESC",
      [kind],
    )
  ).rows;
}
export async function saveRecord(
  actor: Actor,
  kind: string,
  body: any,
  id?: number,
) {
  if (!(recordKinds as readonly string[]).includes(kind))
    domainError("Tipo inválido.");
  allowed(
    actor,
    kind === "notification_settings"
      ? ["ADMIN"]
      : kind === "kit" || kind === "reservation"
        ? ["ADMIN", "ESTOQUE", "PROFESSOR", "COORDENACAO"]
        : kind === "maintenance_plan"
          ? ["ADMIN", "ESTOQUE", "TECNICO"]
          : ["ADMIN", "ESTOQUE", "COORDENACAO"],
  );
  return transaction(async (tx) => {
    const old = id
      ? (
          await tx.query(
            "SELECT * FROM operation_records WHERE id=$1 AND kind=$2 FOR UPDATE",
            [id, kind],
          )
        ).rows[0]
      : null;
    if (id && !old) domainError("Registro não encontrado.", "NOT_FOUND", 404);
    if (
      old &&
      actor.role === "PROFESSOR" &&
      Number(old.created_by) !== actor.id
    )
      domainError("Você pode alterar apenas seus registros.", "FORBIDDEN", 403);
    const title = String(body.title ?? old?.title ?? "").trim(),
      data = structuredClone(body.data ?? old?.data ?? {});
    let status = String(body.status ?? old?.status ?? "Ativo");
    if (!title) domainError("Informe o título.");
    if (kind === "kit") {
      if (!Array.isArray(data.items) || !data.items.length)
        domainError("Adicione os itens do kit.");
      data.base_students = integerQuantity(data.base_students || 1);
      const keys = data.items.map((i: any) =>
        i.is_patrimony ? "a:" + i.patrimony_id : "p:" + i.product_id,
      );
      if (new Set(keys).size !== keys.length)
        domainError("Item repetido no kit.");
      for (const i of data.items) {
        i.quantity = integerQuantity(i.quantity);
        if (
          !(
            await tx.query(
              `SELECT id FROM ${i.is_patrimony ? "patrimonies" : "products"} WHERE id=$1`,
              [i.is_patrimony ? i.patrimony_id : i.product_id],
            )
          ).rows.length
        )
          domainError("Item do kit não encontrado.");
      }
    }
    if (kind === "reservation") {
      if (!["Ativo", "Cancelada", "Concluída"].includes(status))
        domainError("Situação inválida.");
      if (
        !Number.isFinite(Date.parse(data.starts_at)) ||
        !Number.isFinite(Date.parse(data.ends_at))
      )
        domainError("Informe datas e horários válidos.");
      data.starts_at = new Date(data.starts_at).toISOString();
      data.ends_at = new Date(data.ends_at).toISOString();
      if (!data.location_id && !resources(data).length)
        domainError("Selecione um local ou equipamento.");
      if (
        data.location_id &&
        !(
          await tx.query(
            "SELECT id FROM locations WHERE id=$1 AND active=true",
            [data.location_id],
          )
        ).rows.length
      )
        domainError("Local inválido.");
      if (activeReservation({ status }))
        await assertAvailable(tx, data, { recordId: id });
    }
    if (kind === "purchase") {
      const states = [
        "Solicitado",
        "Em cotação",
        "Aprovado",
        "Pedido",
        "Recebido parcialmente",
        "Recebido",
        "Cancelado",
      ];
      if (!old) status = "Solicitado";
      if (!states.includes(status)) domainError("Situação da compra inválida.");
      if (old && status !== old.status) {
        const transitions: Record<string, string[]> = {
          Solicitado: ["Em cotação", "Cancelado"],
          "Em cotação": ["Aprovado", "Cancelado"],
          Aprovado: ["Pedido", "Cancelado"],
          Pedido: ["Cancelado"],
          "Recebido parcialmente": [],
          Recebido: [],
          Cancelado: [],
        };
        if (!transitions[old.status]?.includes(status))
          domainError("Transição de compra inválida.");
        if (status === "Aprovado") allowed(actor, ["ADMIN", "COORDENACAO"]);
        if (status === "Pedido" && !data.supplier_id)
          domainError("Selecione o fornecedor.");
      }
      if (
        old &&
        ["Pedido", "Recebido parcialmente", "Recebido", "Cancelado"].includes(
          old.status,
        ) &&
        JSON.stringify(data) !== JSON.stringify(old.data)
      )
        domainError(
          "Itens de pedido emitido não podem ser alterados; use o recebimento.",
        );
      if (!Array.isArray(data.items) || !data.items.length)
        domainError("Adicione os materiais solicitados.");
      if (
        new Set(data.items.map((i: any) => Number(i.product_id))).size !==
        data.items.length
      )
        domainError("Material repetido.");
      for (const item of data.items) {
        item.quantity = integerQuantity(item.quantity);
        if (
          !(
            await tx.query(
              "SELECT id FROM products WHERE id=$1 AND active=true",
              [item.product_id],
            )
          ).rows.length
        )
          domainError("Material inválido.");
        item.unit_price = Number(item.unit_price || 0);
        if (!Number.isFinite(item.unit_price) || item.unit_price < 0)
          domainError("Preço inválido.");
        item.received_quantity = Number(
          old?.data.items?.find((i: any) => i.product_id === item.product_id)
            ?.received_quantity || 0,
        );
      }
      data.quotations = (data.quotations || []).map((q: any) => ({
        supplier: String(q.supplier || ""),
        total: Number(q.total || 0),
        reference: String(q.reference || ""),
      }));
      if (
        data.quotations.some(
          (q: any) => !Number.isFinite(q.total) || q.total < 0,
        )
      )
        domainError("Cotação inválida.");
      if (
        data.supplier_id &&
        !(
          await tx.query(
            "SELECT id FROM suppliers WHERE id=$1 AND active=true",
            [data.supplier_id],
          )
        ).rows.length
      )
        domainError("Fornecedor inválido.");
    }
    if (kind === "maintenance_plan") {
      data.interval_days = integerQuantity(data.interval_days);
      data.next_date = assertDate(data.next_date);
      if (
        !["Preventiva", "Calibração", "Inspeção", "Higienização"].includes(
          data.type,
        )
      )
        domainError("Tipo de manutenção inválido.");
      if (
        !(
          await tx.query("SELECT id FROM patrimonies WHERE id=$1", [
            data.patrimony_id,
          ])
        ).rows.length
      )
        domainError("Patrimônio inválido.");
    }
    if (kind === "notification_settings") {
      data.enabled = !!data.enabled;
      data.roles = (data.roles || ["ADMIN", "ESTOQUE"]).filter((r: string) =>
        ["ADMIN", "ESTOQUE", "COORDENACAO", "TECNICO"].includes(r),
      );
    }
    const now = new Date().toISOString();
    const record = old
      ? (
          await tx.query(
            "UPDATE operation_records SET title=$1,status=$2,data=$3,updated_at=$4 WHERE id=$5 RETURNING *",
            [title, status, JSON.stringify(data), now, id],
          )
        ).rows[0]
      : await insertNewRow(
          "operation_records",
          {
            kind,
            title,
            status,
            data,
            created_by: actor.id,
            created_at: now,
            updated_at: now,
          },
          tx,
        );
    await audit(
      tx,
      actor,
      "SALVAR_" + kind.toUpperCase(),
      kind,
      record.id,
      title + "; " + status,
    );
    return record;
  });
}

export async function receivePurchase(actor: Actor, id: number, body: any) {
  allowed(actor, ["ADMIN", "ESTOQUE"]);
  return transaction(async (tx) => {
    const order = (
      await tx.query(
        "SELECT * FROM operation_records WHERE id=$1 AND kind='purchase' FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (!order || !["Pedido", "Recebido parcialmente"].includes(order.status))
      domainError("Pedido não está aguardando recebimento.");
    if (!Array.isArray(body.items) || !body.items.length)
      domainError("Informe os materiais recebidos.");
    if (
      new Set(body.items.map((i: any) => Number(i.product_id))).size !==
      body.items.length
    )
      domainError("Material repetido.");
    for (const i of body.items) {
      const item = order.data.items.find(
        (x: any) => Number(x.product_id) === Number(i.product_id),
      );
      if (!item) domainError("Item não pertence ao pedido.");
      const qty = integerQuantity(i.quantity);
      if (Number(item.received_quantity || 0) + qty > item.quantity)
        domainError("Quantidade recebida maior que o restante do pedido.");
      item.received_quantity = Number(item.received_quantity || 0) + qty;
      i.unit_price = item.unit_price;
    }
    const result = await registerEntryTx(
      {
        supplier_id: order.data.supplier_id,
        invoice_number: String(body.invoice_number || ""),
        observations: "Recebimento do pedido #" + id,
        user: actor,
        items: body.items,
      },
      tx,
    );
    order.data.receipts = [
      ...(order.data.receipts || []),
      {
        entry_id: result.entry.id,
        date: new Date().toISOString(),
        items: body.items,
      },
    ];
    const status = order.data.items.every(
      (i: any) => Number(i.received_quantity) >= i.quantity,
    )
      ? "Recebido"
      : "Recebido parcialmente";
    const updated = (
      await tx.query(
        "UPDATE operation_records SET status=$1,data=$2,updated_at=$3 WHERE id=$4 RETURNING *",
        [status, JSON.stringify(order.data), new Date().toISOString(), id],
      )
    ).rows[0];
    await audit(tx, actor, "RECEBER_COMPRA", "Compra", id, status);
    return updated;
  });
}

export async function runMaintenancePlans(actor: Actor) {
  allowed(actor, ["ADMIN", "ESTOQUE", "TECNICO"]);
  return transaction(async (tx) => {
    const plans = (
      await tx.query(
        "SELECT * FROM operation_records WHERE kind='maintenance_plan' AND status='Ativo' FOR UPDATE",
      )
    ).rows;
    const created = [];
    for (const plan of plans) {
      if (plan.data.next_date > businessDay()) continue;
      const open = (
        await tx.query(
          "SELECT id FROM maintenances WHERE patrimony_id=$1 AND status NOT IN ('Atendido','Cancelado','Sem reparo')",
          [plan.data.patrimony_id],
        )
      ).rows.length;
      if (open) continue;
      const order = await insertNewRow(
        "maintenances",
        {
          patrimony_id: plan.data.patrimony_id,
          type: plan.data.type,
          priority: "Média",
          status: "Aberto",
          reason: plan.title,
          send_date: new Date().toISOString(),
          expected_return_date: plan.data.next_date,
          responsible_id: actor.id,
          observations: "Gerada pelo plano #" + plan.id,
          created_at: new Date().toISOString(),
        },
        tx,
      );
      const next = new Date(plan.data.next_date + "T12:00:00Z");
      const today = new Date(businessDay() + "T12:00:00Z");
      const steps = Math.max(
        1,
        Math.floor(
          (today.getTime() - next.getTime()) /
            (86400000 * plan.data.interval_days),
        ) + 1,
      );
      next.setUTCDate(next.getUTCDate() + steps * plan.data.interval_days);
      plan.data.next_date = next.toISOString().slice(0, 10);
      await tx.query(
        "UPDATE operation_records SET data=$1,updated_at=$2 WHERE id=$3",
        [JSON.stringify(plan.data), new Date().toISOString(), plan.id],
      );
      await tx.query(
        "UPDATE patrimonies SET status='Em manutenção' WHERE id=$1",
        [plan.data.patrimony_id],
      );
      await audit(
        tx,
        actor,
        "GERAR_MANUTENCAO",
        "Plano",
        plan.id,
        "Ordem #" + order!.id,
      );
      created.push(order);
    }
    return created;
  });
}

export async function transferBatch(actor: Actor, body: any) {
  allowed(actor, ["ADMIN", "ESTOQUE"]);
  return transaction(async (tx) => {
    const qty = integerQuantity(body.quantity),
      destination = Number(body.destination_location_id);
    const source = (
      await tx.query("SELECT * FROM batches WHERE id=$1 FOR UPDATE", [
        body.batch_id,
      ])
    ).rows[0];
    if (!source || Number(source.quantity) < qty)
      domainError("Saldo do lote insuficiente.");
    if (Number(source.location_id) === destination)
      domainError("Selecione outro local.");
    if (
      !(
        await tx.query("SELECT id FROM locations WHERE id=$1 AND active=true", [
          destination,
        ])
      ).rows.length
    )
      domainError("Destino inválido.");
    const product = (
      await tx.query("SELECT * FROM products WHERE id=$1 FOR UPDATE", [
        source.product_id,
      ])
    ).rows[0];
    const target = (
      await tx.query(
        "SELECT * FROM batches WHERE product_id=$1 AND lower(btrim(batch_number))=lower(btrim($2)) AND location_id=$3 FOR UPDATE",
        [source.product_id, source.batch_number, destination],
      )
    ).rows[0];
    if (target && target.expiration_date !== source.expiration_date)
      domainError("Lote de destino com validade diferente.");
    await tx.query("UPDATE batches SET quantity=quantity-$1 WHERE id=$2", [
      qty,
      source.id,
    ]);
    if (target)
      await tx.query(
        "UPDATE batches SET quantity=quantity+$1,unit_cost=$2 WHERE id=$3",
        [
          qty,
          (Number(target.quantity) * Number(target.unit_cost) +
            qty * Number(source.unit_cost)) /
            (Number(target.quantity) + qty),
          target.id,
        ],
      );
    else {
      const { id, ...row } = source;
      await insertNewRow(
        "batches",
        { ...row, quantity: qty, location_id: destination },
        tx,
      );
    }
    await insertNewRow(
      "movements",
      {
        movement_type: "AJUSTE",
        product_id: product.id,
        product_name: product.name,
        product_code: product.code,
        quantity: 0,
        balance_before: product.current_stock,
        balance_after: product.current_stock,
        user_id: actor.id,
        user_name: actor.name,
        batch_number: source.batch_number,
        reason: `Transferência de ${qty} unidades: local ${source.location_id || "não definido"} para ${destination}. ${String(body.reason || "")}`,
        created_at: new Date().toISOString(),
      },
      tx,
    );
    await audit(
      tx,
      actor,
      "TRANSFERIR_LOTE",
      "Lote",
      source.id,
      `Quantidade ${qty}; destino ${destination}`,
    );
    return { transferred: qty };
  });
}

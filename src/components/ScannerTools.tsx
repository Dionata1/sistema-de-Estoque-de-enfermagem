import React, { useState, useEffect, useRef } from "react";
import QRCode from "qrcode";
import { BrowserMultiFormatReader, IScannerControls } from "@zxing/browser";
import {
  Panel,
  Field,
  Notice,
  inputClass,
  buttonClass,
  secondaryClass,
} from "./ui/OperationalUI";
import { exportToPrint, escapeHtml } from "../utils/exportUtils";
export async function printQrLabels(
  items: {
    id: number;
    name: string;
    code: string;
    kind: "product" | "patrimony";
  }[],
) {
  const popup = window.open("", "_blank", "width=900,height=700");
  if (!popup) {
    window.alert("Permita a janela de impressão neste navegador.");
    return;
  }
  try {
    const labels = await Promise.all(
      items.map(async (i) => {
        const url = location.origin + "/#ceet=" + i.kind + ":" + i.id;
        const qr = await QRCode.toDataURL(url, {
          width: 180,
          margin: 2,
          errorCorrectionLevel: "M",
        });
        return `<div style="display:inline-block;vertical-align:top;page-break-inside:avoid;width:210px;min-height:245px;border:1px solid #ccd5dc;padding:10px;margin:7px;text-align:center"><img src="${qr}" alt="QR" style="width:150px;height:150px"><br><strong>${escapeHtml(i.code)}</strong><br>${escapeHtml(i.name)}</div>`;
      }),
    );
    exportToPrint("Etiquetas de identificação CEET", labels.join(""), popup);
  } catch (e) {
    popup.close();
    window.alert("Não foi possível gerar as etiquetas.");
  }
}
export const ScannerTools: React.FC<{
  products: any[];
  patrimonies: any[];
  onNavigateTab: (tab: string) => void;
}> = ({ products, patrimonies, onNavigateTab }) => {
  const [search, setSearch] = useState(
      decodeURIComponent(location.hash.replace(/^#ceet=/, "")),
    ),
    [error, setError] = useState(""),
    [active, setActive] = useState(false),
    [selected, setSelected] = useState<string[]>([]);
  const video = useRef<HTMLVideoElement>(null),
    controls = useRef<IScannerControls | null>(null),
    mounted = useRef(true),
    scanning = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      scanning.current = false;
      controls.current?.stop();
    };
  }, []);
  const stop = () => {
    scanning.current = false;
    controls.current?.stop();
    controls.current = null;
    setActive(false);
  };
  const scan = async () => {
    setError("");
    setActive(true);
    scanning.current = true;
    try {
      const reader = new BrowserMultiFormatReader();
      const c = await reader.decodeFromVideoDevice(
        undefined,
        video.current!,
        (result) => {
          if (result) {
            setSearch(result.getText());
            stop();
          }
        },
      );
      if (!mounted.current || !scanning.current) c.stop();
      else controls.current = c;
    } catch (e) {
      setError(
        "Não foi possível abrir a câmera. Confira a permissão e o acesso por HTTPS, ou digite o código.",
      );
      setActive(false);
    }
  };
  const all = [
    ...products.map((p) => ({ ...p, kind: "product", display_code: p.code })),
    ...patrimonies.map((p) => ({
      ...p,
      kind: "patrimony",
      display_code: p.patrimony_code,
    })),
  ];
  let normalized = search.trim();
  try {
    if (normalized.includes("#ceet="))
      normalized = new URL(normalized).hash.replace("#ceet=", "");
  } catch {}
  const direct = /^(product|patrimony):(\d+)$/.exec(normalized);
  const matches = direct
    ? all.filter(
        (i) => i.kind === direct[1] && Number(i.id) === Number(direct[2]),
      )
    : all
        .filter((i) =>
          `${i.name} ${i.display_code} ${i.barcode || ""}`
            .toLowerCase()
            .includes(normalized.toLowerCase()),
        )
        .slice(0, 30);
  return (
    <div className="space-y-5">
      <Panel title="Localizar por QR ou código de barras">
        <div className="flex flex-wrap gap-3">
          <input
            aria-label="Código ou nome"
            placeholder="Nome, código, código de barras ou QR"
            className={inputClass + " max-w-xl"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className={buttonClass} onClick={active ? stop : scan}>
            {active ? "Parar câmera" : "Ler com a câmera"}
          </button>
        </div>
        {error && <Notice error>{error}</Notice>}
        <video
          ref={video}
          muted
          playsInline
          className={active ? "w-full max-w-lg rounded-xl" : "hidden"}
        />
      </Panel>
      <Panel title="Resultado e etiquetas">
        <button
          disabled={!selected.length}
          className={buttonClass}
          onClick={() =>
            printQrLabels(
              all
                .filter((i) => selected.includes(i.kind + ":" + i.id))
                .map((i) => ({
                  id: i.id,
                  name: i.name,
                  code: i.display_code,
                  kind: i.kind,
                })),
            )
          }
        >
          Imprimir etiquetas selecionadas
        </button>
        {matches.map((i) => (
          <div
            key={i.kind + ":" + i.id}
            className="flex flex-wrap items-center gap-4 rounded-xl border p-4"
          >
            <input
              type="checkbox"
              aria-label={"Selecionar " + i.name}
              checked={selected.includes(i.kind + ":" + i.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, i.kind + ":" + i.id]
                    : selected.filter((k) => k !== i.kind + ":" + i.id),
                )
              }
            />
            <div className="flex-1">
              <h4 className="font-bold">
                {i.display_code} | {i.name}
              </h4>
              <p className="text-sm">
                {i.kind === "product"
                  ? `Saldo: ${i.current_stock}`
                  : `Situação: ${i.status}`}
              </p>
            </div>
            <button
              className={secondaryClass}
              onClick={() => {
                sessionStorage.setItem(
                  i.kind === "product"
                    ? "ceet_product_search"
                    : "ceet_patrimony_search",
                  i.display_code,
                );
                onNavigateTab(i.kind === "product" ? "products" : "patrimony");
              }}
            >
              Abrir cadastro
            </button>
            <button
              className={secondaryClass}
              onClick={() =>
                printQrLabels([
                  {
                    id: i.id,
                    name: i.name,
                    code: i.display_code,
                    kind: i.kind,
                  },
                ])
              }
            >
              Etiqueta / QR
            </button>
          </div>
        ))}
        {!matches.length && <p>Nenhum item encontrado.</p>}
      </Panel>
    </div>
  );
};

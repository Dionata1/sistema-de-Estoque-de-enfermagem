import React, { useEffect, useRef, useState } from "react";
import { api } from "../services/api";
import { Notice, buttonClass, secondaryClass } from "./ui/OperationalUI";
export function RemoteSupport({
  ticketId,
  isOwner,
  isTechnician,
}: {
  ticketId: number;
  isOwner: boolean;
  isTechnician: boolean;
}) {
  const [active, setActive] = useState(false),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const video = useRef<HTMLVideoElement>(null),
    peer = useRef<RTCPeerConnection | null>(null),
    stream = useRef<MediaStream | null>(null),
    session = useRef<number | null>(null),
    timer = useRef<ReturnType<typeof setInterval> | null>(null),
    iceCount = useRef(0),
    queue = useRef<any[]>([]);
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    peer.current?.close();
    peer.current = null;
    setActive(false);
    if (session.current) {
      api
        .action(`/support/${ticketId}/screen/${session.current}`, "PUT", {
          close: true,
        })
        .catch(() => {});
      session.current = null;
    }
  };
  useEffect(() => () => stop(), [ticketId]);
  const begin = async () => {
    setBusy(true);
    setMessage("");
    try {
      const state = await api.action(`/support/${ticketId}/screen`);
      const pc = new RTCPeerConnection({ iceServers: state.iceServers });
      peer.current = pc;
      iceCount.current = 0;
      queue.current = [];
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          const candidate = event.candidate.toJSON();
          if (session.current)
            api
              .action(`/support/${ticketId}/screen/${session.current}`, "PUT", {
                candidate,
              })
              .catch(() => {});
          else queue.current.push(candidate);
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected")
          setMessage(
            "Tela conectada. O compartilhamento pode ser encerrado a qualquer momento.",
          );
        if (pc.connectionState === "failed")
          setMessage(
            "A conexão não foi estabelecida. Em redes diferentes, confira a configuração de conexão do suporte.",
          );
      };
      pc.ontrack = (event) => {
        if (video.current) video.current.srcObject = event.streams[0];
      };
      if (isOwner) {
        const media = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
        stream.current = media;
        media.getTracks().forEach((track) => {
          pc.addTrack(track, media);
          track.onended = stop;
        });
        if (video.current) video.current.srcObject = media;
        await pc.setLocalDescription(await pc.createOffer());
        const created = await api.action(
          `/support/${ticketId}/screen`,
          "POST",
          { offer: pc.localDescription?.toJSON() },
        );
        session.current = created.id;
      } else {
        if (!state.session)
          throw new Error("O solicitante ainda não compartilhou a tela.");
        session.current = state.session.id;
        await pc.setRemoteDescription(state.session.data.offer);
        await pc.setLocalDescription(await pc.createAnswer());
        await api.action(
          `/support/${ticketId}/screen/${session.current}`,
          "PUT",
          { answer: pc.localDescription?.toJSON() },
        );
      }
      for (const candidate of queue.current)
        await api.action(
          `/support/${ticketId}/screen/${session.current}`,
          "PUT",
          { candidate },
        );
      queue.current = [];
      setActive(true);
      setMessage("Aguardando conexão com o outro participante...");
      let polling = false;
      timer.current = setInterval(async () => {
        if (polling) return;
        polling = true;
        try {
          const latest = await api.action(`/support/${ticketId}/screen`);
          if (!latest.session || latest.session.id !== session.current) {
            stop();
            setMessage("Compartilhamento encerrado.");
            return;
          }
          if (isOwner && latest.session.data.answer && !pc.remoteDescription)
            await pc.setRemoteDescription(latest.session.data.answer);
          if (pc.remoteDescription) {
            const candidates =
              latest.session.data[isOwner ? "viewer_ice" : "owner_ice"] || [];
            while (iceCount.current < candidates.length) {
              await pc.addIceCandidate(candidates[iceCount.current]);
              iceCount.current++;
            }
          }
        } catch (e) {
          setMessage((e as Error).message);
        } finally {
          polling = false;
        }
      }, 1500);
    } catch (e) {
      stop();
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-xl border p-3">
      <p className="text-sm font-semibold">Acompanhamento de tela</p>
      <p className="text-xs text-slate-500">
        O solicitante escolhe o que compartilhar. O técnico acompanha a imagem,
        sem controlar o computador.
      </p>
      {message && <Notice>{message}</Notice>}
      <video
        ref={video}
        autoPlay
        playsInline
        muted={isOwner}
        className={
          active ? "w-full max-h-96 rounded-lg bg-slate-950" : "hidden"
        }
      />
      {active ? (
        <button className={secondaryClass} onClick={stop}>
          Encerrar compartilhamento
        </button>
      ) : (
        (isOwner || isTechnician) && (
          <button disabled={busy} className={buttonClass} onClick={begin}>
            {busy
              ? "Conectando..."
              : isOwner
                ? "Compartilhar minha tela"
                : "Acompanhar tela do solicitante"}
          </button>
        )
      )}
    </div>
  );
}

import React, { useState, useEffect } from "react";
export function OnlineStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online ? null : (
    <p
      role="status"
      className="mb-4 rounded-xl bg-amber-100 p-3 text-sm text-amber-900"
    >
      Sem conexão. As consultas já abertas podem continuar visíveis. Reconecte
      antes de registrar entradas, saídas ou devoluções.
    </p>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { isRoomsAvailable, roomsClient } from "../../SERVICEs/rooms_store";

/* The agents PuPu paired (#556 BC-009): one account each, seated in any
   number of rooms. Read through the owner's IPC (no credential ever comes
   back), refreshed on demand and, while `enabled`, every POLL_MS so
   presence in other rooms stays roughly current. Where rooms are not
   available (web build, an older bridge) it stays empty and never throws. */

const POLL_MS = 10 * 1000;
const EMPTY = Object.freeze({ agents: [], twins: [], skillVersion: null, selfUpdateSince: null, loaded: false });

const useAgentAccounts = (enabled = true) => {
  const [state, setState] = useState(EMPTY);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    if (!isRoomsAvailable()) return;
    try {
      const result = await roomsClient.listAgents();
      if (!alive.current) return;
      setState({
        agents: Array.isArray(result?.agents) ? result.agents : [],
        twins: Array.isArray(result?.twins) ? result.twins : [],
        skillVersion: result?.skill_version ?? null,
        selfUpdateSince: result?.skill_self_update_since ?? null,
        loaded: true,
      });
    } catch (_error) {
      if (alive.current) setState((prev) => ({ ...prev, loaded: true }));
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    reload();
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, reload]);

  return { ...state, reload };
};

export default useAgentAccounts;

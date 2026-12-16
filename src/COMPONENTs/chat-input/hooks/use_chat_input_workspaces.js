import { useMemo, useState, useEffect } from "react";
import { readWorkspaces } from "../../settings/runtime";
import { subscribeSettings } from "../../../SERVICEs/settings_repository";
import { build_workspace_options } from "../utils/build_workspace_options";

/**
 * Loads workspace list and builds Select-compatible options.
 *
 * @returns {{ workspaceOptions: Array }}
 */
const useChatInputWorkspaces = () => {
  const [workspaces, setWorkspaces] = useState([]);

  useEffect(() => {
    const refresh = () => setWorkspaces(readWorkspaces());
    const unsubscribe = subscribeSettings(({ namespace }) => {
      if (namespace === "runtime") refresh();
    });
    refresh();
    return unsubscribe;
  }, []);

  const workspaceOptions = useMemo(
    () => build_workspace_options(workspaces),
    [workspaces],
  );

  return { workspaceOptions };
};

export default useChatInputWorkspaces;

import { useEffect, useState } from "react";
import { INITIAL_STATE_PREVIEW_EVENT, readInitialStatePreview } from "./storage";

/* Whether Settings > Developer > Initial state asks `page` to show its
   first-run state (#484). Follows the switch at once; always false outside
   development Electron. */
const useInitialStatePreview = (page) => {
  const [on, setOn] = useState(() => readInitialStatePreview(page));
  useEffect(() => {
    const sync = () => setOn(readInitialStatePreview(page));
    sync();
    window.addEventListener(INITIAL_STATE_PREVIEW_EVENT, sync);
    return () => window.removeEventListener(INITIAL_STATE_PREVIEW_EVENT, sync);
  }, [page]);
  return on;
};

export default useInitialStatePreview;

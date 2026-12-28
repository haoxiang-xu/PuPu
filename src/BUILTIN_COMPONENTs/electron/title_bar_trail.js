/* Share the leading edge with the sidebar toggle. Leave one compact
   trail slot ahead of a room's member chip, even as its name changes. */
export const titleBarTrail = (clearsTrafficLights, roomOpen = false) => {
  const toggleLeft = clearsTrafficLights ? 90 : 14;
  const gap = 12;
  const left = toggleLeft + 12 + 15 + gap; // toggle margin and half-width
  const width = roomOpen ? 260 : 440;
  return { toggleLeft, left, width, membersLeft: left + width + gap };
};

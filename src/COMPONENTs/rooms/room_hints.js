import Tooltip from "../../BUILTIN_COMPONENTs/tooltip/tooltip";
import { RoomAvatar } from "./room_atoms";

/* Hints in a chat room (#484), both in the app's own tooltip: the default
   bubble, its colours and its radius, nothing drawn on top.

   RoomHint names an icon-only control. A control that is hidden until its
   row is hovered passes `hidden`: the hint's wrapper then lets the pointer
   through as the control does, so an invisible action never answers.

   PeopleHint lists people: one row each, their avatar, their name and
   what they did (`trailing`), for "who reacted with what" and the like. A
   row can be `dim` (shown, but not what the trigger is about). Past `max`
   rows the rest are counted in a last line. */

const HINT_TRIGGER = ["hover", "focus"];
const WRAPPER = { display: "inline-flex" };
const WRAPPER_HIDDEN = { display: "inline-flex", pointerEvents: "none" };

export const RoomHint = ({ label, hidden = false, position = "top", children }) => (
  <Tooltip
    label={hidden ? "" : label}
    position={position}
    trigger={HINT_TRIGGER}
    close_delay={0}
    /* A click leaves the button focused; the hint goes with the pointer. */
    focus_visible_only
    style={{ whiteSpace: "nowrap" }}
    wrapper_style={hidden ? WRAPPER_HIDDEN : WRAPPER}
  >
    {children}
  </Tooltip>
);

export const PEOPLE_HINT_MAX = 10;
const AVATAR = 18;

const PeopleList = ({ people, max, moreLabel }) => {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  return (
    <div
      data-testid="room-people-hint"
      style={{ display: "flex", flexDirection: "column", gap: 4, padding: "2px 2px" }}
    >
      {shown.map((p) => (
        <div
          key={p.id}
          data-testid="room-people-hint-row"
          data-member-id={p.id}
          data-dim={p.dim ? "true" : undefined}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            minHeight: AVATAR + 2,
            opacity: p.dim ? 0.5 : 1,
          }}
        >
          <RoomAvatar member={p.member} size={AVATAR} dot={false} />
          <span
            style={{
              flex: 1,
              minWidth: 0,
              maxWidth: 160,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {p.name}
          </span>
          {p.trailing != null && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
                marginLeft: 4,
                flexShrink: 0,
                fontSize: 14,
                lineHeight: 1,
              }}
            >
              {p.trailing}
            </span>
          )}
        </div>
      ))}
      {rest > 0 && moreLabel && (
        <span data-testid="room-people-hint-more" style={{ opacity: 0.6, paddingLeft: AVATAR + 8 }}>
          {moreLabel(rest)}
        </span>
      )}
    </div>
  );
};

export const PeopleHint = ({
  people,
  max = PEOPLE_HINT_MAX,
  moreLabel,
  position = "top",
  children,
}) => (
  <Tooltip
    tooltip_component={
      people?.length ? <PeopleList people={people} max={max} moreLabel={moreLabel} /> : ""
    }
    position={position}
    trigger={HINT_TRIGGER}
    close_delay={0}
    focus_visible_only
    wrapper_style={WRAPPER}
  >
    {children}
  </Tooltip>
);

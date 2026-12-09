const SKILL_PREFIX = "__openbox_skill__:";

export const buildOfflineToolSelection = (toolOptions, selectedTools, skill, toolDisabled) => {
  if (!skill) return { options: toolOptions, value: selectedTools };
  return {
    options: [
      ...toolOptions.map(option => toolDisabled ? { ...option, disabled: true } : option),
      ...skill.skills.map(item => ({
        value: `${SKILL_PREFIX}${item.key}`,
        label: item.identity?.name || item.key,
        disabled: skill.disabled,
      })),
    ],
    value: [...selectedTools, ...(skill.value ? [`${SKILL_PREFIX}${skill.value}`] : [])],
  };
};

export const applyOfflineToolSelection = (next, selectedTools, skill, toolDisabled, setTools) => {
  const nextTools = next.filter(value => !value.startsWith(SKILL_PREFIX));
  const nextSkills = next.filter(value => value.startsWith(SKILL_PREFIX)).map(value => value.slice(SKILL_PREFIX.length));
  if (!toolDisabled && (nextTools.length !== selectedTools.length || nextTools.some(value => !selectedTools.includes(value)))) setTools(nextTools);
  if (skill && !skill.disabled) {
    const added = nextSkills.find(value => value !== skill.value);
    const chosen = added || (nextSkills.includes(skill.value) ? skill.value : "");
    if (chosen !== skill.value) skill.onChange(chosen);
  }
};

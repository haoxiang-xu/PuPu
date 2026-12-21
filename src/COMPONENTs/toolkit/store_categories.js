/* The store's categories (#207, #484): by what a plugin is for, the way the
   App Store groups apps, not by how it is built. Each registry category
   lands in exactly one store category; skills have a category of their own
   because skill packs carry no registry category. */
export const STORE_CATEGORIES = Object.freeze([
  { id: "developer", icon: "code", labelKey: "toolkit.store_cat_developer", registry: ["dev", "devops"] },
  { id: "browser", icon: "globe", labelKey: "toolkit.store_cat_browser", registry: ["browser"] },
  { id: "productivity", icon: "lightbulb", labelKey: "toolkit.store_cat_productivity", registry: ["productivity"] },
  { id: "communication", icon: "chat", labelKey: "toolkit.store_cat_communication", registry: ["communication"] },
  { id: "files", icon: "folder", labelKey: "toolkit.store_cat_files", registry: ["workspace"] },
  { id: "memory", icon: "brain", labelKey: "toolkit.store_cat_memory", registry: ["memory"] },
  { id: "skills", icon: "command", labelKey: "toolkit.store_cat_skills", registry: [] },
]);

export const SKILLS_CATEGORY_ID = "skills";

export const getStoreCategory = (id) => STORE_CATEGORIES.find((category) => category.id === id) || null;

/* The store category a registry entry belongs to, or null. */
export const storeCategoryForRegistry = (registryCategory) => {
  const value = String(registryCategory || "").trim().toLowerCase();
  if (!value) return null;
  return STORE_CATEGORIES.find((category) => category.registry.includes(value))?.id || null;
};

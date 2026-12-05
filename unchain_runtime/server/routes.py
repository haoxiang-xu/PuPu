import character_defaults
import character_store
from route_auth import _is_authorized, _json_error
from route_blueprint import api_blueprint
from unchain_adapter import (
    _extract_workspace_roots_from_options,
    _resolve_workspace_roots,
    cancel_tool_confirmations,
    get_capability_catalog,
    get_default_model_capabilities,
    get_embedding_provider_catalog,
    get_display_model_id,
    get_model_capability_catalog,
    get_model_name,
    get_runtime_config,
    get_toolkit_catalog,
    get_toolkit_catalog_v2,
    get_toolkit_metadata,
    stream_chat,
    stream_chat_events,
    resume_chat_interaction_events,
    submit_tool_confirmation,
)
from durable_interaction_host import (
    DurableInteractionHostError,
    cancel_chat_execution,
    get_pending_interaction,
    interaction_receipt_handoff,
    record_interaction_receipt,
)
from mcp_toolkits import (
    check_mcp_toolkit_health,
    configure_mcp_toolkit,
    delete_mcp_toolkit,
    install_mcp_toolkit,
    list_installed_mcp_toolkits,
    reload_mcp_toolkits,
)
from skill_packs import (
    delete_skill_pack,
    install_skill_pack,
    list_installed_skill_packs,
)
from mcp_oauth import (
    cancel_mcp_oauth_start,
    disconnect_mcp_oauth,
    get_mcp_oauth_attempt_status,
    get_mcp_oauth_status,
    handle_mcp_oauth_callback,
    start_mcp_oauth,
)
from mcp_oauth_apps import (
    configure_mcp_oauth_app,
    delete_mcp_oauth_app,
    list_mcp_oauth_apps,
)
from mcp_store_metadata import (
    list_mcp_store_metadata,
    reload_mcp_store_metadata,
)
from mcp_external_registries import (
    approve_mcp_store_entry,
    delete_mcp_store_registry,
    import_mcp_store_registry,
    list_mcp_store_entries,
    list_mcp_store_registries,
    refresh_mcp_store_registry,
    revoke_mcp_store_entry_approval,
    validate_mcp_store_registry,
)

import route_catalog  # noqa: F401
import route_chat  # noqa: F401
import route_projection  # noqa: F401
import route_characters  # noqa: F401
import route_memory  # noqa: F401
import route_memory_v2  # noqa: F401
import route_openbox_history  # noqa: F401
import route_openbox_attachments  # noqa: F401
import route_openbox_features  # noqa: F401
import route_openbox_tools  # noqa: F401
import route_recipes  # noqa: F401
import route_skeleton_resources  # noqa: F401
import route_mcp  # noqa: F401
import route_skillpacks  # noqa: F401
import route_skills  # noqa: F401
import route_interject  # noqa: F401
import route_computer_use  # noqa: F401
import route_providers  # noqa: F401

_kmeans_2d_numpy = route_projection._kmeans_2d_numpy

# Route modules register their endpoints on api_blueprint when imported, and
# tests and sibling route modules reach the adapter helpers through this module.
__all__ = [
    "route_catalog",
    "route_chat",
    "route_projection",
    "route_characters",
    "route_memory",
    "route_memory_v2",
    "route_recipes",
    "route_skeleton_resources",
    "route_mcp",
    "route_skillpacks",
    "route_skills",
    "route_interject",
    "route_computer_use",
    "route_providers",
    "_extract_workspace_roots_from_options",
    "_resolve_workspace_roots",
    "api_blueprint",
    "_is_authorized",
    "_json_error",
    "_kmeans_2d_numpy",
    "cancel_tool_confirmations",
    "cancel_chat_execution",
    "character_defaults",
    "character_store",
    "get_capability_catalog",
    "get_default_model_capabilities",
    "get_embedding_provider_catalog",
    "get_display_model_id",
    "get_model_capability_catalog",
    "get_model_name",
    "get_runtime_config",
    "get_toolkit_catalog",
    "get_toolkit_catalog_v2",
    "get_toolkit_metadata",
    "check_mcp_toolkit_health",
    "configure_mcp_toolkit",
    "configure_mcp_oauth_app",
    "cancel_mcp_oauth_start",
    "delete_mcp_toolkit",
    "delete_mcp_oauth_app",
    "disconnect_mcp_oauth",
    "get_mcp_oauth_attempt_status",
    "get_mcp_oauth_status",
    "handle_mcp_oauth_callback",
    "install_mcp_toolkit",
    "list_mcp_oauth_apps",
    "list_installed_mcp_toolkits",
    "list_mcp_store_entries",
    "list_mcp_store_metadata",
    "list_mcp_store_registries",
    "reload_mcp_toolkits",
    "reload_mcp_store_metadata",
    "refresh_mcp_store_registry",
    "install_skill_pack",
    "list_installed_skill_packs",
    "delete_skill_pack",
    "start_mcp_oauth",
    "stream_chat",
    "stream_chat_events",
    "resume_chat_interaction_events",
    "submit_tool_confirmation",
    "DurableInteractionHostError",
    "get_pending_interaction",
    "interaction_receipt_handoff",
    "record_interaction_receipt",
    "delete_mcp_store_registry",
    "import_mcp_store_registry",
    "approve_mcp_store_entry",
    "revoke_mcp_store_entry_approval",
    "validate_mcp_store_registry",
]

"""A private MCP SDK session preserving the server's original tool schemas."""
import asyncio
import concurrent.futures
import threading
from contextlib import AsyncExitStack


class MCPSession:
    def __init__(self, command=None, args=None, *, config=None):
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._loop.run_forever, daemon=True)
        self._thread.start()
        self._stack = None
        self._session = None
        self._ready = concurrent.futures.Future()
        config = config or {'transport': 'stdio', 'command': command, 'args': args}
        self._lifecycle = asyncio.run_coroutine_threadsafe(self._serve(config), self._loop)
        self.tools = self._ready.result(timeout=15)

    def _run(self, coroutine):
        return asyncio.run_coroutine_threadsafe(coroutine, self._loop).result(timeout=15)

    async def _serve(self, config):
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client
        try:
            async with AsyncExitStack() as stack:
                if config.get('transport') == 'stdio':
                    params = StdioServerParameters(command=config['command'], args=config.get('args') or [],
                                                   env=config.get('env') or {}, cwd=config.get('cwd') or None)
                    streams = await stack.enter_async_context(stdio_client(params))
                elif config.get('transport') == 'streamable_http':
                    from mcp.client.streamable_http import streamablehttp_client
                    streams = await stack.enter_async_context(streamablehttp_client(config['url'], headers=config.get('headers') or {}))
                else:
                    raise ValueError('unsupported_transport')
                self._session = await stack.enter_async_context(ClientSession(*streams[:2]))
                await self._session.initialize()
                result = await self._session.list_tools()
                self._stop = asyncio.Event()
                tools = [tool.model_dump(by_alias=True, exclude_none=True) for tool in result.tools]
                for tool in tools:
                    self._validate_schema(tool['inputSchema'])
                self._ready.set_result(tools)
                await self._stop.wait()
        except BaseException as exc:
            if not self._ready.done():
                self._ready.set_exception(exc)
            raise

    @staticmethod
    def _validate_schema(schema):
        import jsonschema
        def walk(value, depth=0):
            if depth > 64:
                raise ValueError('schema_too_deep')
            if isinstance(value, dict):
                for key, item in value.items():
                    if key in ('$ref', '$dynamicRef') and (not isinstance(item, str) or not item.startswith('#')):
                        raise ValueError('external_schema_reference')
                    walk(item, depth + 1)
            elif isinstance(value, list):
                for item in value:
                    walk(item, depth + 1)
        walk(schema)
        jsonschema.validators.validator_for(schema).check_schema(schema)

    def validate(self, name, arguments):
        import jsonschema
        tool = next((item for item in self.tools if item['name'] == name), None)
        if tool is None:
            raise ValueError('tool_unavailable')
        jsonschema.validate(arguments, tool['inputSchema'])

    def current_tools(self):
        result = self._run(self._session.list_tools())
        tools = [tool.model_dump(by_alias=True, exclude_none=True) for tool in result.tools]
        for tool in tools:
            self._validate_schema(tool['inputSchema'])
        return tools

    def call(self, name, arguments):
        self.validate(name, arguments)
        result = self._run(self._session.call_tool(name, arguments))
        return result.model_dump(by_alias=True, exclude_none=True)

    def close(self):
        failure = None
        if self._session is not None:
            self._loop.call_soon_threadsafe(self._stop.set)
            try:
                self._lifecycle.result(timeout=5)
            except Exception as exc:
                self._lifecycle.cancel()
                failure = exc
        self._loop.call_soon_threadsafe(self._loop.stop)
        self._thread.join(timeout=2)
        if failure is not None or self._thread.is_alive():
            raise RuntimeError('mcp_disconnect_unconfirmed') from failure

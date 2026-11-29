import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from app.agents.orchestrator import AgentStepLimitExceeded, run_agent
from app.agents.tools import calculator


class ScriptedModel:
    def __init__(self, responses):
        self.responses = list(responses)
        self.inputs = []
        self.bound_tools = []

    def bind_tools(self, tools):
        self.bound_tools = tools
        return self

    async def ainvoke(self, messages):
        self.inputs.append(list(messages))
        return self.responses.pop(0)


def calculator_call(call_id="call-1"):
    return {
        "name": "calculator",
        "args": {"expression": "19 * 23"},
        "id": call_id,
        "type": "tool_call",
    }


@pytest.mark.asyncio
async def test_agent_executes_tool_then_returns_final_answer():
    model = ScriptedModel(
        [
            AIMessage(content="", tool_calls=[calculator_call()]),
            AIMessage(content="19 times 23 is 437."),
        ]
    )

    answer = await run_agent(
        model,
        [SystemMessage(content="Be helpful"), HumanMessage(content="What is 19 times 23?")],
        [calculator],
        max_steps=2,
        timeout_seconds=5,
    )

    assert answer == "19 times 23 is 437."
    assert [tool.name for tool in model.bound_tools] == ["calculator"]
    tool_messages = [message for message in model.inputs[1] if isinstance(message, ToolMessage)]
    assert len(tool_messages) == 1
    assert tool_messages[0].content == "437"
    assert "available tools" in model.inputs[0][0].content


@pytest.mark.asyncio
async def test_agent_stops_before_exceeding_tool_call_limit():
    model = ScriptedModel(
        [
            AIMessage(content="", tool_calls=[calculator_call("call-1")]),
            AIMessage(content="", tool_calls=[calculator_call("call-2")]),
        ]
    )

    with pytest.raises(AgentStepLimitExceeded):
        await run_agent(
            model,
            [HumanMessage(content="Keep calculating")],
            [calculator],
            max_steps=1,
            timeout_seconds=5,
        )

    assert len(model.inputs) == 2

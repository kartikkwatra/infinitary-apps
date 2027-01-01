# A refused summary is named, not the context limit

Outside issues #2815 and #3701: a provider refused to summarize a long conversation, and the first mate or a crewmate met the same refusal again on every try.
That conversation now ends and a fresh one goes on, as one over the context limit already does.
The fresh first mate conversation's opening words say that the provider refused to summarize the previous one, instead of naming the context limit.
A crewmate's `turn-failed` wake, for a task whose fresh conversation was refused a summary too, says the same before it names the ways that replace the conversation, which are unchanged.
A crewmate that goes on in a new conversation is told that cause as well.
Each wake and opening is its fact's one home; the fixed context does not grow, since the words are served only with them.
No other served sentence changed.

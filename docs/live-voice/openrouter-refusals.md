# A call OpenRouter refuses

A call on an OpenRouter account that is refused with a 402 or 403 reads the account's key once (`ProviderSpendingLimits.refused`), since the voice connection shows only the refusal's status.
A spent limit holds the account and the call says the provider's limit is reached, never that it needs a sign-in; a refused key asks for one.
Any other 403 reads as a provider that could not be reached.
What each refusal means is [A limit set at OpenRouter](../quota.md#a-limit-set-at-openrouter).

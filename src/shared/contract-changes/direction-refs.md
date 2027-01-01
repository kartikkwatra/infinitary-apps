# A card's standing directions are read with its knowledge references

`inf:knowledge:refs` gains an optional `directions` list in its request: each standing direction a card's body names, with the revision the line naming it read, and its `ids` may be empty.
Its answer gains an optional `directions` list: each named direction the reader may see, with its words at that revision, whom it is for, and whether it was revised or retired since.
A first mate without this change refuses a request that lists directions, so a newer window leaves each direction's id as plain text and still links the concepts and findings, which it asks for apart.
A window without this change asks for no direction and shows each id as plain text.

# What Skishes' tool experiments found

December 8, 2026

For the ChatGPT models tested, Skishes' usual tool definitions gave the best balance
of completed tasks, requests, and latency. The strongest improvement came from telling
the model when to look up a missing detail. That wording is available in the
[benchmark runner](../benchmark.md#try-looking-up-details-before-asking).

The experiments used fresh agents, a synthetic household inbox and calendar, and a
fake web search service. The scoring checked saved state when a task required a change.

## Full definitions and tools on demand

A grid of 24 tasks, seven ways of offering tools, two sets of enabled tools, and
three trials per combination ran on `gpt-6.2-sol` at medium effort. Of 1,008 trials,
906 completed and 905 passed. ChatGPT returned 101 usage-limit errors and one other
provider error, so coverage differed by arm. The single scored failure came from a
schedule check that found no task after the agent called the update tool. Its cause
was unresolved.

With household tools, the usual definitions used a median of 8,274 uncached input
tokens and took 4.8 seconds per turn. The alternatives used 9,397 to 10,475 uncached
input tokens and took 6.2 to 8.3 seconds, despite sending fewer total input tokens.
With all tools enabled, several command variants used about as many uncached tokens
as the usual definitions and still took longer. The models often batched commands
without a suggestion to use scripts.

The ChatGPT cache reused the full definitions across requests. A short list placed
after a changing timestamp missed much of that reuse, and loading tools added
requests. The prototype moved the list before changing content and the timestamp to
the end of the chat instructions. All three variants in the next run on
`gpt-6.1-terra` at medium effort passed 44 of 48 trials each. The usual definitions
still had the lowest median uncached input and time. That comparison used a different
model from the first grid, so it cannot isolate the effect of changing the order.

## First-sentence descriptions

The usual definitions and a version that kept only the first sentence of each tool
and argument description each passed 44 of 48 trials on Terra at medium effort.
The serialized definitions shrank from 35,387 to 29,393 bytes. Mean input fell from
16,075 to 13,621 tokens per turn, while mean uncached input rose from 1,891 to 2,562
and mean time went from 4.7 to 5.0 seconds. Median uncached input was close across
the two arms at 1,774 and 1,688 tokens. Argument schemas accounted for much of the
remaining size. This run did not show a consistent improvement in uncached input or time.

## Look before asking

Each arm ran four trials of four tasks on GPT Terra at medium effort. All 32 turns
finished. The tool definitions and fixtures were the same in both arms.

| Task | Usual instructions | With lookup instruction |
| --- | --- | --- |
| Set a reminder two days before the power bill is due | 0/4 | 4/4 |
| Put Grandma's arrival on the calendar | 0/4 | 3/4 |
| Recall a locker combination from an earlier chat | 4/4 | 4/4 |
| Suggest a name for a goldfish | 4/4 | 4/4 |

The baseline asked the person for the date in all eight email-dependent trials.
The additional line prompted a Gmail query in every trial. On the remaining miss,
the fake inbox returned no matches for `grandma arrival`. A broader `grandma`
query returns the fixture email. The model searched Gmail in three of four recall
trials even though the earlier chat supplied the answer. The goldfish task used no
tools in either arm.

The sources and tasks were synthetic and the comparison covered one model at one
reasoning level. The next question is whether starting with the most likely source
keeps the gain while reducing unnecessary searches.

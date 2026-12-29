# Tasks in a container

`src/core/workspace/taskClone.integration.test.ts` has a budget of 15 s.
It runs real git over throwaway projects and the clones of their tasks, many git processes a case, at the run's own priority; the slowest case took 2.6 s on a busy Mac.

`src/core/environments/taskEnvironments.integration.test.ts` keeps the default 5 s.
It runs the real container scripts and relay over a stand-in runtime whose containers are shells of the computer, and real git through loopback; the slowest case took 0.5 s on a Mac.

`src/core/homeMove/joinedContainers.integration.test.ts` has a budget of 15 s.
It lays out a work service's folder with real git and hands it over; its one case took 0.6 s on a Mac.

`src/core/orchestrator/crewBrief.contained.integration.test.ts` keeps the default 5 s.
It starts a task over a stand-in session and container, with real git for its project and its clone; its one case took 0.3 s on a Mac.

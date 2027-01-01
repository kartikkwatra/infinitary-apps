# Panels follow the project filter

The phone's own project filter takes panels off the Panels tab by the rule the iPhone and the desktop follow (`docs/project-focus.md`, "Panels and the focus").
A panel the computer's layout sets to other projects (`PhonePanelLayout.panelProjects`) leaves the column, and a panel on All projects stays.
Its page runs on out of sight, so All projects brings it back in its place with its fold.
A tab left with no panel gives way to Home, or to Tasks in a wide window's sidebar.
`PhonePanelOrder.showsIn`, `offForFocus` and `inFocus` port `panelShowsIn` and `offForFocus` (`src/shared/panelProjects.ts`).
`PhonePanelsTest` replays the desktop's reading of every case and of one layout under each focus, from the fixture the iPhone's test reads.
The `project-filter` journey checks it on a phone and a tablet.

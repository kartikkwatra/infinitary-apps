/**
 * The words of the wakes a crewmate hears that `jobWakes.ts` words, but a job
 * that exited: its timed wait and check-back, its quiet heavy run, its memory
 * and a capture the app stopped (INF-2625's plan, the wakes row;
 * `tests/helpers/wakeWords.ts` says why), byte for byte.
 */

import {
  type CrewmateJobWakeKind,
  pinWakeWords,
  type WordsCases,
} from "../../../tests/helpers/wakeWords";

const CASES: WordsCases<CrewmateJobWakeKind> = {
  "timed-wait-over": [
    {
      name: "with a reason and a job",
      wake: {
        facts: {
          kind: "timed-wait-over",
          reason: "the journeys run",
          job: { command: "pnpm e2e critical-path", runMs: 1_260_000 },
        },
      },
      words:
        'The time this task was waiting for has come (the journeys run). Your background job is still running after 21m: "pnpm e2e critical-path". Read its output so far: if it is stuck or waiting on something that will not come, stop it and say so; if it is still making progress, report again with check_back for your next look. Carry on from where you stopped.',
    },
    // INF-11899 part H: a job its shell runs names the command that stops it.
    {
      name: "with a job its shell runs",
      wake: {
        facts: {
          kind: "timed-wait-over",
          job: { command: "pnpm test:repeats", runMs: 3_600_000, jobId: "30d411a0" },
        },
      },
      words:
        'The time this task was waiting for has come. Your background job 30d411a0 is still running after 1h: "pnpm test:repeats". Read its output so far: if it is stuck or waiting on something that will not come, stop it with `infinitary-load-axi cancel 30d411a0` and say so; if it is still making progress, report again with check_back for your next look. Carry on from where you stopped.',
    },
    {
      // The host's key for a Claude client's unnamed work is no id the crewmate saw.
      name: "with a Claude client's unnamed background work",
      wake: {
        facts: {
          kind: "timed-wait-over",
          job: {
            command: "background work in the Claude client",
            runMs: 1_260_000,
            jobId: "client-4740c721",
          },
        },
      },
      words:
        'The time this task was waiting for has come. Your background job is still running after 21m: "background work in the Claude client". Read its output so far: if it is stuck or waiting on something that will not come, stop it and say so; if it is still making progress, report again with check_back for your next look. Carry on from where you stopped.',
    },
    {
      name: "with a Claude client's background task",
      wake: {
        facts: {
          kind: "timed-wait-over",
          job: { command: "Run the long suite", runMs: 1_260_000, jobId: "bybac1mss" },
        },
      },
      words:
        'The time this task was waiting for has come. Your background job is still running after 21m: "Run the long suite". Read its output so far: if it is stuck or waiting on something that will not come, stop it and say so; if it is still making progress, report again with check_back for your next look. Carry on from where you stopped.',
    },
    // #516 (INF-11765): the job runs the waiting wrapper while its heavy run has not left its line.
    {
      name: "with a job whose heavy run waits behind others in its line",
      wake: {
        facts: {
          kind: "timed-wait-over",
          reason: "the dependency install",
          job: {
            command: "infinitary-load-axi run --processors 4 --memory-mib 12288 -- pnpm install",
            runMs: 420_000,
            jobId: "5d1e9c07",
            waiting: { waitedMs: 360_000, computer: "Mac mini", ahead: 2, reason: "line" },
          },
        },
      },
      words:
        'The time this task was waiting for has come (the dependency install). Your background job 5d1e9c07 has not started yet: its heavy run "infinitary-load-axi run --processors 4 --memory-mib 12288 -- pnpm install" has waited 6m in Mac mini\'s heavy-run line, with 2 runs ahead, and starts once the runs ahead of it have started. If you no longer need it, stop it with `infinitary-load-axi cancel 5d1e9c07` and say so; otherwise report again with check_back for your next look. Carry on from where you stopped.',
    },
    {
      name: "with a job whose heavy run waits for disk space",
      wake: {
        facts: {
          kind: "timed-wait-over",
          job: {
            command: "infinitary-load-axi run --processors 2 --memory-mib 4096 -- pnpm build",
            runMs: 3_600_000,
            jobId: "30d411a0",
            waiting: {
              waitedMs: 3_540_000,
              computer: "this computer",
              ahead: 1,
              reason: "capacity",
              disk: true,
            },
          },
        },
      },
      words:
        'The time this task was waiting for has come. Your background job 30d411a0 has not started yet: its heavy run "infinitary-load-axi run --processors 2 --memory-mib 4096 -- pnpm build" has waited 59m in this computer\'s heavy-run line, with 1 run ahead, and starts once the disk holding its work has free space again. If you no longer need it, stop it with `infinitary-load-axi cancel 30d411a0` and say so; otherwise report again with check_back for your next look. Carry on from where you stopped.',
    },
    {
      name: "bare",
      wake: { facts: { kind: "timed-wait-over" } },
      words: "The time this task was waiting for has come. Carry on from where you stopped.",
    },
    // #1318, INF-13176's plan part check-back-wakes-under-card: a check-back
    // due while a card waits on the captain says the card still waits.
    {
      name: "under a card that waits on the captain",
      wake: {
        facts: {
          kind: "timed-wait-over",
          reason: "the captain's see-it-later ask",
          captainCard: { title: "Run the Windows check on your runner?" },
        },
      },
      words:
        'The time this task was waiting for has come (the captain\'s see-it-later ask). The card "Run the Windows check on your runner?" is still up and waits on the captain: this wake is your own check-back, not their answer, and asks nothing of them, so put no new question to them about what still waits. Carry on from where you stopped.',
    },
    {
      name: "under an answer note the captain has not read",
      wake: { facts: { kind: "timed-wait-over", captainCard: {} } },
      words:
        "The time this task was waiting for has come. The task still waits on the captain: this wake is your own check-back, not their answer, and asks nothing of them, so put no new question to them about what still waits. Carry on from where you stopped.",
    },
  ],
  "check-back-ask": [
    {
      name: "its one wording",
      wake: {
        facts: {
          kind: "check-back-ask",
          command: "pnpm vitest run",
          runMs: 420_000,
          boundMs: 7_200_000,
        },
      },
      words:
        'Your turn ended while your background job is still running after 7m: "pnpm vitest run". Nothing tells you if it stalls until it ends or runs for 2h. Report again with check_back: how many minutes until you look at it again, and what you wait for. The app wakes you then with the job\'s facts. If you are not waiting on it, say so in that report.',
    },
    // #516 (INF-11765): a job whose heavy run has not left its line has not started.
    {
      name: "with a job whose heavy run waits under memory pressure",
      wake: {
        facts: {
          kind: "check-back-ask",
          command: "infinitary-load-axi run --processors 4 --memory-mib 12288 -- pnpm install",
          runMs: 420_000,
          boundMs: 7_200_000,
          waiting: { waitedMs: 360_000, computer: "Mac mini", ahead: 0, reason: "pressure" },
        },
      },
      words:
        "Your turn ended while your background job has not started yet: its heavy run \"infinitary-load-axi run --processors 4 --memory-mib 12288 -- pnpm install\" has waited 6m in Mac mini's heavy-run line, with no runs ahead, and starts once the computer's memory pressure eases. Nothing tells you when it starts. Report again with check_back: how many minutes until you look at it again, and what you wait for. The app wakes you then with the job's facts. If you are not waiting on it, say so in that report.",
    },
    {
      name: "with a job whose heavy run waits for its computer's readings",
      wake: {
        facts: {
          kind: "check-back-ask",
          command: "infinitary-load-axi run --processors 2 --memory-mib 2048 -- pnpm test",
          runMs: 60_000,
          boundMs: 7_200_000,
          waiting: { waitedMs: 60_000, computer: "Studio", ahead: 0, reason: "unavailable" },
        },
      },
      words:
        "Your turn ended while your background job has not started yet: its heavy run \"infinitary-load-axi run --processors 2 --memory-mib 2048 -- pnpm test\" has waited 1m in Studio's heavy-run line, with no runs ahead, and starts once the computer's readings come back. Nothing tells you when it starts. Report again with check_back: how many minutes until you look at it again, and what you wait for. The app wakes you then with the job's facts. If you are not waiting on it, say so in that report.",
    },
  ],
  // INF-11418: a lab run's demand and run time from a line journal, with a quiet stretch added.
  "heavy-run-quiet": [
    {
      name: "a run that has a saved admission time, with many waiting",
      wake: {
        facts: {
          kind: "heavy-run-quiet",
          label: "Mac mini",
          hold: "32bfca7f-d888-459c-89b7-fe6e0e183810",
          demand: { cpu: 1, memoryBytes: 2_576_980_378 },
          quietMs: 600_000,
          runningMs: 5_700_000,
          waiting: 36,
        },
      },
      words:
        "Your heavy run 32bfca7f-d888-459c-89b7-fe6e0e183810 on Mac mini has used almost no processor for 10m while 36 other runs wait in its line. It holds 1 processor and 2.40 GB declared and has run 1h 35m. If its program is stuck or waiting on something that will not come, end it with `infinitary-load-axi cancel 32bfca7f-d888-459c-89b7-fe6e0e183810` and say so in your next report; if it is still making progress, leave it running. The app stopped nothing.",
    },
    {
      name: "a run with no saved admission time and one run waiting",
      wake: {
        facts: {
          kind: "heavy-run-quiet",
          label: "This computer",
          hold: "32bfca7f-d888-459c-89b7-fe6e0e183810",
          demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
          quietMs: 660_000,
          waiting: 1,
        },
      },
      words:
        "Your heavy run 32bfca7f-d888-459c-89b7-fe6e0e183810 on This computer has used almost no processor for 11m while 1 other run waits in its line. It holds 4 processors and 8.00 GB declared. If its program is stuck or waiting on something that will not come, end it with `infinitary-load-axi cancel 32bfca7f-d888-459c-89b7-fe6e0e183810` and say so in your next report; if it is still making progress, leave it running. The app stopped nothing.",
    },
  ],
  // #480 (INF-11789's plan, part 2): the lab VM's 2,960,756 kB of memory gives a
  // 1,421,201,408-byte ceiling (less the 1.5 GiB reserve); a 400 MiB holder was stopped.
  "crew-memory": [
    {
      name: "the system slows a task's programs at the ceiling",
      wake: {
        facts: {
          kind: "crew-memory",
          label: "Lab VM",
          event: "held",
          program: "exec python3 /home/admin/lab/hog.py 32",
          memoryBytes: 1_279_081_267,
          ceilingBytes: 1_421_201_408,
        },
      },
      words:
        "The system is slowing your task's programs on Lab VM: together they use 1.19 GB, at the 1.32 GB memory ceiling that every task's programs share there. The largest is `exec python3 /home/admin/lab/hog.py 32`. While they stay there the system slows them rather than stopping one, so they may seem stuck. If a program is running away, end it; if the work needs this much memory, run less at once or wait for other programs to end. The app stopped nothing.",
    },
    {
      name: "the system stops a program it can name",
      wake: {
        facts: {
          kind: "crew-memory",
          label: "Lab VM",
          event: "stopped",
          program: "exec python3 /home/admin/lab/hold.py 400",
          memoryBytes: 421_527_552,
          ceilingBytes: 1_421_201_408,
        },
      },
      words:
        "The system stopped your program `exec python3 /home/admin/lab/hold.py 400` on Lab VM when memory ran out: it last used 0.39 GB, under the 1.32 GB memory ceiling that every task's programs share there. Your other programs and the app keep running, and whatever started it sees it killed by a signal (status 137 in a shell). Decide whether to run it again with less running beside it or with a smaller job, and say what you did in your next report. The app stopped nothing itself.",
    },
    {
      name: "the system stops a program it cannot name",
      wake: {
        facts: {
          kind: "crew-memory",
          label: "This computer",
          event: "stopped",
          memoryBytes: 421_527_552,
          ceilingBytes: 1_421_201_408,
        },
      },
      words:
        "The system stopped one of your programs on This computer when memory ran out: it last used 0.39 GB, under the 1.32 GB memory ceiling that every task's programs share there. Your other programs and the app keep running, and whatever started it sees it killed by a signal (status 137 in a shell). Decide whether to run it again with less running beside it or with a smaller job, and say what you did in your next report. The app stopped nothing itself.",
    },
    // #480 (INF-11789's plan, part 3): the reproduction PC's 12,287 MiB give a
    // 10,307,082,649-byte ceiling; Windows refused the hog at 10.2 GB.
    {
      name: "Windows refuses a program more memory at the ceiling",
      wake: {
        facts: {
          kind: "crew-memory",
          label: "Windows PC",
          event: "held",
          refused: true,
          program: "powershell.exe -NoProfile -File hog.ps1",
          memoryBytes: 10_281_000_000,
          ceilingBytes: 10_307_082_649,
        },
      },
      words:
        "Your program `powershell.exe -NoProfile -File hog.ps1` asked for more memory on Windows PC than the system allows your task's programs: together they use 9.57 GB, at the 9.60 GB memory ceiling that every task's programs share there. The system refused the request instead of letting it starve the app, so a program may now fail or end with an out-of-memory error. Your other programs and the app keep running. If a program is running away, end it; if the work needs this much memory, run less at once or wait for other programs to end, and say what you did in your next report. The app stopped nothing.",
    },
  ],
  // INF-17679: the app names a program it stopped for opening the microphone.
  "capture-stopped": [
    {
      name: "the app stops a program that opened the microphone",
      wake: {
        facts: {
          kind: "capture-stopped",
          label: "Studio Mac",
          device: "microphone",
          program: "recorder",
        },
      },
      words:
        "The app stopped your program `recorder` on Studio Mac because it opened the microphone or asked macOS for it. A person allowed the app itself to use the microphone, never a task's program, and macOS cannot tell the two apart. Whatever started it sees it killed by a signal (status 137 in a shell). Do not run it again as it is: the app stops it each time. Use a recorded file instead, or in Chromium its made-up microphone (`--use-fake-device-for-media-stream`), which the app lets go on, and if the work truly needs the microphone, say so in your report. Say what was stopped in your next report.",
    },
    {
      name: "macOS named no program",
      wake: {
        facts: {
          kind: "capture-stopped",
          label: "Studio Mac",
          device: "microphone",
          program: "",
        },
      },
      words:
        "The app stopped one of your programs on Studio Mac because it opened the microphone or asked macOS for it. A person allowed the app itself to use the microphone, never a task's program, and macOS cannot tell the two apart. Whatever started it sees it killed by a signal (status 137 in a shell). Do not run it again as it is: the app stops it each time. Use a recorded file instead, or in Chromium its made-up microphone (`--use-fake-device-for-media-stream`), which the app lets go on, and if the work truly needs the microphone, say so in your report. Say what was stopped in your next report.",
    },
  ],
};

pinWakeWords("every wake a crewmate hears, byte for byte", CASES);

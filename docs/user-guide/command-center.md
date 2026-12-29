# Command center, notifications and PDF reports

## Command Center

*Command Center* in the menu shows one project on one page. It updates by itself while runs go on.

| Part | What it shows |
| --- | --- |
| Key figures | Pass rate of the last 7 days compared with the 7 days before, runs that go on now, release gates that did not pass, open defects, requirements with an approved test case |
| Release readiness | Six checks: release gates, automated tests, test cases, critical defects, requirements and security. *Not known* means that there is no recent result, and it is never shown as fine. The checks follow fixed rules, and a person decides on the release |
| Needs attention | Critical defects, runs that wait because their worker is not running, schedules that did not start, scripts that wait for approval, requirements without tests. Each line opens the place where you can act |
| Results of the last 14 days | Passed and failed tests of each day in the project's time zone, automated and manual, also as a table |
| Running now, Latest failures, Release gates, Next planned runs | Each line opens the run or pipeline. Dates are shown in the time zone of your computer |
| Assigned to me | Your open defects and manual tests |
| Workers | Whether the programs that run the tests are ready |

Junior Testers see their own work and the open defects. A resolved defect counts as open until someone has tested it again and it is closed.

The *Dashboard* shows in one line for each project what is running, what failed and which gates did not pass.

## Notifications

The bell at the top shows a dot when there is something new. You are told when

- a run or pipeline that you started has ended,
- a pipeline that started by itself did not pass, or a schedule did not start. Admin and Senior Testers of the project get this,
- a test or defect is assigned to you. Several unread tests are counted together,
- a defect that you reported or that is assigned to you changes, or someone comments on it,
- an AI analysis that you asked for is ready.

You are not told about your own changes, nor about projects that you are not a member of. *All notifications* in the menu of the bell opens the page where you switch each kind off or on. Notifications are deleted after 90 days.

They appear in TEST IQ and in [VS Code](vs-code.md#notifications). TEST IQ does not send e-mail or chat messages.

## PDF reports

*Reports* has the button *PDF* next to HTML, Excel and CSV. The file contains the same figures and rows as the page, on A4.

- At most 2,000 rows are printed, and the file says so if there are more. Excel and CSV contain all of them.
- English and other languages in Latin, Greek or Cyrillic letters, Hindi, Marathi, Telugu, Tamil, Kannada and Malayalam can be printed. Other signs, such as emoji, appear as "?".

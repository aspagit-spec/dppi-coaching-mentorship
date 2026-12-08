# Guide for mentors and DPPI reviewers

## For mentors

### Before you travel (with a connection)

1. Open the tool in Chrome on your phone or tablet and sign in. On Android, choose **Install app** or **Add to Home screen**.
2. On the home screen, tap **Download for offline use**. This saves your assigned facilities, the current tool version, recent visit history and every unfinished action. The time of the last download is shown.
3. Optional: start the visit and press **Fetch from DHIS2** on the Data Verification page, so the DHIS2 values (column C) and reporting rates are already filled in.

### At the facility (works with no network)

Tap **+ New visit**, search for the facility, and check the visit type and date. If the facility has unfinished actions, **Follow-up visit** is suggested and the actions are loaded into Section B.

Work through the tabs in any order. Everything saves on the phone as you type, so you can close the app and continue later. The coloured label at the top always shows where your work is:

| Label | Meaning |
|---|---|
| **Saved on this device (offline)** | Safe on the phone; it uploads when you reconnect |
| **Pending sync** | Uploading now, or waiting to retry |
| **Synced** | The server has the same copy |
| **Needs attention** | Read the message. The visit may have been changed on another device, or the submission may be incomplete. |

| Tab | What to do |
|---|---|
| A. Visit | Check the facility details, add the in-charge's name and phone, capture GPS, and confirm the three reporting months |
| B. Previous actions | For each unfinished action, set the status now and give a reason if it is not completed. The original owner and due date stay as agreed. |
| C–D. Assessment | Tap Yes, Partial, No or N/A for each item and write what you saw. The means of verification is under each question. Domain scores and the overall score update as you go. **Pending** means not answered yet. |
| Data verification | For each tracer and month, enter A (register recount), B (summary form) and C (DHIS2). Leave a box **empty** if you could not get the value, and type **0** only if the true value is zero. VF, B = C and accuracy calculate automatically, as do C4.5 and C7.4. The "n of 15 indicator-months evaluated" line shows how much was verified. To verify other indicators too, tap **+ Add indicator** at the bottom: give it a name, optionally its DHIS2 data element UID (so **Fetch from DHIS2** fills column C), and enter A, B and C for each month. Added indicators get the same checks, count towards C4.5 and C7.4 together with the tracers, and appear in the report and exports. |
| E. Coaching | Add one session per topic. Tick the mentees who attended, and the male and female counts fill in automatically. |
| Attendance | Add each mentee once, even if they attended several sessions. Each person signs on the screen or ticks the acknowledgement. |
| F–H. Findings | Strengths, the top three gaps, challenges by level, and anything corrected on the spot |
| I. Action plan | Use **+ Add action for C…** under any item scored No or Partial, or add actions here. Each action needs an item code, gap, action, responsible person, level and due date. |
| J. Sign-off | You and the facility in-charge sign. If anything is edited afterwards, the tool asks you both to sign again. Then tap **Complete/Submit**. If anything is still missing, the list above the button shows what, and each line takes you to the right tab. |
| Report | **Print / save as PDF**, or **Share** the report with the in-charge (for example, by WhatsApp or e-mail as an HTML file) |

**Never write patient names, register numbers or patient IDs.** The tool warns you if a note looks like one.

### After the visit

Submit within **5 working days**; the deadline is shown on the Sign-off tab. If you submitted offline, the time you pressed **Complete/Submit** is recorded and uploaded when you reconnect. Completed visits go to the DPPI HMIS Specialist / M&E Specialist (not the DHMT). If they return the visit, the reason appears at the top of the visit. Correct it, sign again with the in-charge (or use the digital acknowledgement by phone), and submit again.

## For the DPPI HMIS Specialist / M&E Specialist (reviewers)

1. Open **Review** to see visits awaiting review, returned visits and approved visits (all districts, or the districts assigned to you), with each visit's score and whether it was submitted on time.
2. Open a visit to read the full report and its audit trail.
3. Choose one of:
   - **Return for correction**: write what needs fixing. The mentor sees it on their device.
   - **Approve & sign**: sign or acknowledge as the DPPI HMIS Specialist / M&E Specialist. This is the final sign-off, and the visit becomes read-only.
District M&E Officers (DHMT) can open their district's visits, reports and dashboard, but do not return or approve visits.

**Rounds and targets.** On the **Dashboard**, pick a **Round** to see coverage for that round instead of a quarter. With a round selected, the coverage table shows each district's target facilities (and the coverage target %), the facilities visited, how much of the target is achieved, and staff mentored against the target. Only completed visits (submitted, returned or approved) dated within the round count.

National administrators (including the superuser) and DPPI HMIS / M&E Specialists (reviewers) set rounds with **Set rounds & targets** on the Dashboard. A reviewer assigned to specific districts can only set the targets for those districts in an existing round; the round's name and dates, new rounds and deleting rounds are for administrators and country-wide reviewers. To set up a round: give the round a name and dates (or tap *This quarter* / *Next quarter*), then for each district enter the target number of facilities or the coverage target % (each fills in the other), and optionally a target number of staff to mentor. *Apply to all districts* sets the same coverage % everywhere. Rounds can be edited or deleted later; visits are never affected.

4. **Dashboard** shows, for your district and the selected quarter: visit coverage, repeat-visit score trends, data discrepancies by indicator (the 6 standard indicators, every indicator added at visits, and a combined total that is the basis of C4.5 and C7.4), coaching topics, mentees reached, submission timeliness and overdue actions. Use the export buttons for CSV files that open in Excel. **Export added indicators** gives one row per month for every indicator added at visits; choose a district in the box beside it (it starts on the dashboard's district). Attendance export includes staff names and phone numbers: keep it within DPPI and the DHMT, and note that every export is logged.

## Known limitations and next steps

- The hospital ward-level module is waiting for the TWG decision. Adding a module shown only for hospitals is a template change plus a small filter in the form.
- User accounts are created by a national administrator (**Users** screen for mentors and DPPI reviewers, or the administrator script). There is no self-service password reset yet.
- Sharing the report from the phone sends an HTML file, and PDF needs the device's print-to-PDF. A server-generated PDF could be added.
- Two people editing the same draft on different phones is detected and flagged; the mentor chooses which version to keep. Changes are not merged field by field.

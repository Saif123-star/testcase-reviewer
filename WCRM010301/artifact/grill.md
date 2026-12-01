# Grill: WCRM010301

**Status:** `agreed`
**DR page:** [WCRM010301] TMT Activity Maintenance - PM
**URL:** https://tdem.atlassian.net/wiki/spaces/TC1/pages/1646690475/WCRM010301+TMT+Activity+Maintenance+-+PM
**Version:** 151
**Attachments:** `Item_desc_Periodic_Maintenance(Activity_Master_Maintenance)_TMT_301 (3) (1).xlsx` v1, `API_Details_Periodic_Maintenance(Activity_Master_Maintenance)_TMT_3013.xlsx` v1, `Data_Map_Periodic_Maintenance(Activity_Master_Maintenance)_TMT (2) (2) (1) (2) 1 (1) (1).xlsx` v1

This is the full scope identified from the DR: screen, fields, actions, APIs, and validation rules.
Agree it once. Both contracts are written from this file. Do not create a second grill.

## Screen logic

**Objective:** The objective of this screen is to allow TMT users to configure Periodic Maintenance (TMT) activity setup by maintaining Service/Repair Inspection Items, mandatory item settings, Contact Process, Communication Channel, and Activity Day definitions for the selected Activity Type. The maintained configuration will be used as the master setup during call plan generation and customer follow-up activities.

**Pre-condition:** - User must be logged into the CRM system with valid credentials and TMT role access.
- Required master data must be available for Activity Type, Repair/Service Code, Contact Process, and Channel.

**Post-condition:** - Upon successful Save, the system stores the Service & Repair Inspection Item configuration, including Item, Mandatory, Contact Process, Channel, and Activity Day details.
- Saved configuration becomes available for activity generation and customer follow-up processing.
- Mandatory flag configuration is saved and used to identify Repair/Inspection Code Items that Dealer must include in activity.
- Deleted Item records are no longer displayed after successful Save and should not be available to the Dealer (DLR).
- Dealer should be able to see and configured the added item from TMT.

## Screens to build (UX Design only)

_No screen mockup under **UX Design**. Other page images were not fetched._

## Screen modes

| Mode | Section | Description |
|---|---|---|
| Initial Mode | Activity Type | System loads the screen with Periodic Maintenance as the selected Activity Type. On selection of Periodic Maintenance Item Radio button, Periodic Maintenance Item section data will be displayed. |
| Initial Mode | Service and Repair Inspection Item | Service and Repair Inspection Item grid is displayed. Repair/Inspection Code Items dropdowns, Mandatory checkboxes, Add Row, and Delete Row actions are disabled. Row Number and Status columns are displayed in read-only mode. |
| Initial Mode | Contact Channel Details | Contact Channel Details grid is displayed. Contact Process and Channel dropdowns, Activity Day field, Add Button and Delete Icon actions are enabled. Row Number and Status columns are displayed in read-only mode. |
| Initial Mode | Action Button Section | Save button and Set template will be displayed and enabled |
| Add Mode | Activity Type | Activity Type options are displayed and enabled for selection. |
| Add Mode | Service and Repair Inspection Item | Service and Repair Inspection Item grid is displayed. Item dropdowns and Mandatory checkboxes are enabled. Add Row and Delete Row actions are available and enabled. Row Number and Status columns are displayed in read-only mode. |
| Add Mode | Contact Channel Details | Contact Channel Details grid is displayed. Contact Process and Channel dropdowns are enabled for selection. Activity Day field is enabled. Add Button and Delete Icon actions are available. Row Number and Status columns are displayed in read-only mode. |
| Add Mode | Action Button Section | Save button and Set template will be displayed and enabled |

## Fields (page + Item_Desc)

| Field | Section | Source |
|---|---|---|
| Repair/Inspection Code | Service & Repair Inspection | dr-page:Display Order |
| Activity Day & Channel | Contact Channel Details | dr-page:Display Order |
| Periodic Maintenance | Activity Type | item-desc:UI_Components |
| Additional Rejected Job | Activity Type | item-desc:UI_Components |
| DCM Vehicle | Activity Type | item-desc:UI_Components |
| TCFR+ | Activity Type | item-desc:UI_Components |
| SSC/SCS | Activity Type | item-desc:UI_Components |
| Body & Paint | Activity Type | item-desc:UI_Components |
| BP Insurance Renewal | Activity Type | item-desc:UI_Components |
| Upload | Activity Type | item-desc:UI_Components |
| Post Service Follow Up (PSFU) | Activity Type | item-desc:UI_Components |
| Status | Common | item-desc:UI_Components |
| NO. | Service & Repair Inspection | item-desc:UI_Components |
| Description | Service & Repair Inspection | item-desc:UI_Components |
| Mandatory | Service & Repair Inspection | item-desc:UI_Components |
| Action | Service & Repair Inspection | item-desc:UI_Components |
| Add Row | Service & Repair Inspection | item-desc:UI_Components |
| Contact Process | Contact Channel Details | item-desc:UI_Components |
| Channel | Contact Channel Details | item-desc:UI_Components |
| Activity Day | Contact Channel Details | item-desc:UI_Components |
| Add Row | Contact Channel Details | item-desc:UI_Components |
| Delete Row | Contact Channel Details | item-desc:UI_Components |
| Save | Footer | item-desc:UI_Components |

## Actions / buttons / events

| Action | State / note | Source |
|---|---|---|
| EVT_WCRM010301_01 Load Screen | System loads Setup Activity screen with default PM configuration | item-desc:UI_Events |
| EVT_WCRM010301_02 Select Periodic Maintenance | User selects the "Periodic Maintenance" radio button | item-desc:UI_Events |
| EVT_WCRM010301_03 Add Inspection Row | User clicks Add Row to add inspection | item-desc:UI_Events |
| EVT_WCRM010301_04 Delete Inspection Row | User deletes inspection row | item-desc:UI_Events |
| EVT_WCRM010301_05 Select Repair Code | User selects repair/inspection code | item-desc:UI_Events |
| EVT_WCRM010301_06 Update Mandatory | User updates mandatory checkbox | item-desc:UI_Events |
| EVT_WCRM010301_07 Add Contact Row | User clicks Add Row in contact section | item-desc:UI_Events |
| EVT_WCRM010301_08 Enter Activity Day | User enters activity day numeric value only | item-desc:UI_Events |
| EVT_WCRM010301_09 Save Activity | User clicks Save to store configuration | item-desc:UI_Events |
| EVT_WCRM010301_10 Update Action | User opens the created activity by TMT then Radio button will be disabled and Activity Type cannot be changed | item-desc:UI_Events |

## APIs (from workbook)

- API-WCRM010301-001 (api-map:API_Endpoints)
- API-WCRM010301-005 (api-map:API_Endpoints)
- API-WCRM010301-006 (api-map:API_Endpoints)
- API-WCRM010301-007 (api-map:API_Endpoints)
- API-WCRM010301-002 (api-map:API_Endpoints)
- API-WCRM010301-003 (api-map:API_Endpoints)
- API-WCRM010301-004 (api-map:API_Endpoints)

## UX images (UX Design section only)

_None._


## Figma design (UI is generated from it through the Figma Dev Mode MCP server)

| File key | Node id | Link | Source |
|---|---|---|---|
| `YOzP9s2yKCJr4yf6XlNPAO` | `801:31910` | https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=801-31910&t=1ZaLM4ugqW7S0Syo-1 | dr-page |

## Access

| Role | Screen Access |
| --- | --- |
| TMT | Y |
| DLR - Admin | Y |
| DLR - User (Staff) | Y |
| DLR-Manager | Y |

## Validation rules

Stored once on this grill. The UI contract and the API contract copy this list. They do not keep a second copy.

| Rule | Message | Source |
|---|---|---|
| ON_Load: User attempts navigation with unsaved changes. | Changes have been made. Do you wish to proceed? | dr-page:Validation Rules (Logging Message) |
| ON_Load: Unable to retrieve data during page load. | Unable to retrieve data during page load. | dr-page:Validation Rules (Logging Message) |
| Save: Item value is not selected for one or more Service and repair Inspection Item rows. | {field} is required. | dr-page:Validation Rules (Logging Message) |
| Save: Same Service and repair Inspection Item exists in multiple rows. | Duplicate record exists. | dr-page:Validation Rules (Logging Message) |
| Action (Delete Icon): User clicks Delete icon for Service and repair Inspection Item or Contact Channel Details row. | Are you sure to delete data? | dr-page:Validation Rules (Logging Message) |
| Save: User clicks Save without changes to the configuration. | No changes to save. | dr-page:Validation Rules (Logging Message) |
| Save: Setup configuration saved successfully. | Record saved successfully. | dr-page:Validation Rules (Logging Message) |
| Save: Template is not selected for Email/SMS/Line OA. | Template is required for {channel}. | dr-page:Validation Rules (Logging Message) |
| Save: User clicks Save button. | Do you wish to save changes? | dr-page:Validation Rules (Logging Message) |
| Save/ Tab-out Contact Process: Contact Process is blank. | {field} is required. | dr-page:Validation Rules (Logging Message) |
| Save/ Tab-out Channel: Channel is blank. | {field} is required. | dr-page:Validation Rules (Logging Message) |
| Save/ Tab-out Activity Day: Activity Day is blank. | {field} is required. | dr-page:Validation Rules (Logging Message) |
| Save: Duplicate Contact Process and Channel combination exists. | Duplicate record exists. | dr-page:Validation Rules (Logging Message) |
| Save/ Tab-out Activity Day: Non-numeric value entered. | Invalid numeric value. | dr-page:Validation Rules (Logging Message) |
| Save/ Tab-out Activity Day: Activity Day outside allowed range. | {field} must be between {min} and {max}. | dr-page:Validation Rules (Logging Message) |
| Save/ Tab-out Activity Day: Activity Day exceeds allowed length. | {field} must not exceed {max} characters. | dr-page:Validation Rules (Logging Message) |
| Save: System exception occurred while retrieving screen data, database connection failure, API service unavailable, or unexpected server-side error. | An unexpected error occurred, please contact administrator. | dr-page:Validation Rules (Logging Message) |
| Save: The selected Repair/Inspection record is currently being used in one or more Dealer Activity Setup records. Records that are in use cannot be deleted. | Repair/Inspection Code is currently in use and cannot be deleted. | dr-page:Validation Rules (Logging Message) |
| ON_Load: Multiple activity configurations found for the specified Activity Type in TMT. | Multiple activity records found for specified Activity Type in TMT. | dr-page:Validation Rules (Logging Message) |
| ON_Load: No activity configuration exists for the specified Activity Type in TMT. | No activity configured yet for specified Activity Type in TMT. | dr-page:Validation Rules (Logging Message) |
| Save/Update: Activity Day is outside the allowed range for Contact Process "Service Follow-up". | Invalid Activity Day. | dr-page:Validation Rules (Logging Message) |
| Save/Update: No active Repair/Inspection item exists in the Service & Repair Inspection grid. | Repair/Inspection code is required. | dr-page:Validation Rules (Logging Message) |
| Activity name: The Activity Name must not be empty and must follow maximum length constraints. |  | dr-page:Validations (Frontend Check) |
| Inspection selection: At least one inspection item must be selected. |  | dr-page:Validations (Frontend Check) |
| Channel: Channel selection is mandatory for each row. |  | dr-page:Validations (Frontend Check) |
| Service Follow-up: Activity Day is an editable textbox on selection of “Service Follow-up” Contact Process that allows users to enter a value between -30 and 30. The field is blank by default. |  | dr-page:Validations (Frontend Check) |
| Activity day: Activity Day must be a mandatory and should have valid numeric value max digit 2 and Range -30 |  | dr-page:Validations (Frontend Check) |
| At least one Contact Process record must be configured. |  | dr-page:Submit Validations (Business Validations) |
| Contact Process is mandatory for each row. |  | dr-page:Submit Validations (Business Validations) |
| Channel is mandatory for each row. |  | dr-page:Submit Validations (Business Validations) |
| Activity Day is mandatory and cannot be blank. |  | dr-page:Submit Validations (Business Validations) |
| Duplicate Contact Process + Channel combinations are not allowed. |  | dr-page:Submit Validations (Business Validations) |
| Activity Day must contain numeric values only. |  | dr-page:Submit Validations (Business Validations) |
| Activity Day must be within the configured minimum and maximum range defined in the backend. |  | dr-page:Submit Validations (Business Validations) |
| System should display appropriate validation messages when any validation rule fails. |  | dr-page:Submit Validations (Business Validations) |
| Records with validation errors should not be saved until all errors are resolved. |  | dr-page:Submit Validations (Business Validations) |
| Periodic Maintenance is mandatory |  | item-desc:UI_Components:mandatory |
| Repair/Inspection Code is mandatory |  | item-desc:UI_Components:mandatory |
| Description is mandatory |  | item-desc:UI_Components:mandatory |
| Description max length 255 |  | item-desc:UI_Components:length |
| Contact Process is mandatory |  | item-desc:UI_Components:mandatory |
| Channel is mandatory |  | item-desc:UI_Components:mandatory |
| Activity Day is mandatory |  | item-desc:UI_Components:mandatory |
| Activity Day max length 5 |  | item-desc:UI_Components:length |
| Save is mandatory |  | item-desc:UI_Components:mandatory |
| User clicks Save to store configuration | Validation failed, mandatory fields missing or error occurred during saving | item-desc:UI_Events:EVT_WCRM010301_09 |
| User opens the created activity by TMT then Radio button will be disabled and Activity Type cannot be changed | Validation failed, mandatory fields missing or error occurred during saving | item-desc:UI_Events:EVT_WCRM010301_10 |

## Conflict and ambiguity review

Complete each comparison after reviewing all listed evidence. Record each discrepancy below with both source locators, impact, a direct question, and the developer's answer. The grill is marked agreed automatically when every comparison is checked and every recorded conflict and decision has an answer.

| ID | Comparison | Required cross-check | Status |
|---|---|---|---|
| dr_vs_ux | DR page vs UX images | Fields, labels, defaults or sample values, required markers, sections, actions, messages, and navigation destinations | checked |
| dr_vs_item_desc | DR page vs Item_Desc | Fields, control types, mandatory flags, defaults, actions/events, and event outcomes | checked |
| api_map_vs_data_map | API_Data_Map_Details vs DATA_MAP | API IDs, operation names, event associations, request/response fields, and data mappings | checked |
| rules_vs_workbook | DR rules vs workbook behavior | Validation/business rules against mandatory flags and UI event behavior | checked |
| flow_consistency | Flow consistency | Screen modes, post-conditions, and event success/failure paths against each other | checked |

Automated cross-check candidates: **31** (see `raw/digest.md` › Cross-check candidates). Every candidate needs a persisted disposition before the grill can be agreed.

### Cross-check candidate dispositions

| Candidate | Disposition | Record |
|---|---|---|
| CHK-01 | dismissed | Display Order label combines two Contact Channel columns (Activity Day, Channel) that exist in Item_Desc. |
| CHK-02 | dismissed | DR 'Add' button is the Add Row button in Item_Desc. |
| CHK-03 | conflict | Conflict CONFLICT-006 |
| CHK-04 | gap | Nonblocking gap: Behavior of the other Activity Type radios (Additional Rejected Job, DCM Vehicle, etc.) is unstated; only Periodic Maintenance is specified. — This DR scopes Periodic Maintenance; other types presumably handled by their own DRs. |
| CHK-05 | dismissed | Common is an Item_Desc grouping for the Status field, not a screen mode section. |
| CHK-06 | dismissed | Footer is the Action Button Section holding Save. |
| CHK-07 | gap | Nonblocking gap: Lookup GET APIs for contact-processes and channels have no DATA_MAP entity. — Master-data lookups; the values are addressed by CONFLICT-001/003. |
| CHK-08 | gap | Nonblocking gap: DATA_MAP entity ENT_004 API list omits PUT/DELETE used in field mappings. — Workbook housekeeping; field mappings are present. |
| CHK-09 | gap | Nonblocking gap: DATA_MAP entity ENT_007 API list differs from its field mappings. — Workbook housekeeping; field mappings are present. |
| CHK-10 | gap | Nonblocking gap: Combo path /WCRM0001/ differs from endpoint path /WCRM200011/ for inspection-codes. — Endpoint table lists the lookup under WCRM200011; combo path looks like a typo. |
| CHK-11 | gap | Nonblocking gap: Combo path /WCRM0001/ differs from endpoint path for contact-processes. — Same prefix typo as CHK-10. |
| CHK-12 | gap | Nonblocking gap: Combo path /WCRM0001/ differs from endpoint path for channels. — Same prefix typo as CHK-10. |
| CHK-13 | dismissed | Status is system-generated (ADD/UPD/DEL) and always sent; not user-mandatory. |
| CHK-14 | dismissed | Mandatory checkbox is optional to tick but always sent as Y/N (default N). |
| CHK-15 | conflict | Conflict CONFLICT-005 |
| CHK-16 | gap | Nonblocking gap: Delete note refers to a 'Mileage record' not present on this screen; the in-use delete rule applies to which records? — ERR0039 states the in-use block for Repair/Inspection codes; wording looks inherited from another DR. |
| CHK-17 | gap | Nonblocking gap: Generic 'appropriate validation messages' wording. — Specific messages are catalogued in section 4. |
| CHK-18 | conflict | Conflict CONFLICT-004 |
| CHK-19 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-20 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-21 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-22 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-23 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-24 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-25 | gap | Nonblocking gap: Event IDs in API workbook (EVT-WCRM010301-001/002/010/020) do not match Item_Desc UI events (EVT_WCRM010301_01..10). — ID format/numbering mismatch; intent is inferable from API purposes. |
| CHK-26 | dismissed | Delete Row is covered by EVT_WCRM010301_04 Delete Inspection Row and the Delete Icon rule. |
| CHK-27 | gap | Nonblocking gap: Event has no API in API_Endpoints.Event_ID (load/delete/mandatory are client-side or via save; Save/Update map to POST/PUT under a different event ID). — Behavior inferable from API purposes; save APIs exist. |
| CHK-28 | gap | Nonblocking gap: Event has no API in API_Endpoints.Event_ID (load/delete/mandatory are client-side or via save; Save/Update map to POST/PUT under a different event ID). — Behavior inferable from API purposes; save APIs exist. |
| CHK-29 | gap | Nonblocking gap: Event has no API in API_Endpoints.Event_ID (load/delete/mandatory are client-side or via save; Save/Update map to POST/PUT under a different event ID). — Behavior inferable from API purposes; save APIs exist. |
| CHK-30 | gap | Nonblocking gap: Event has no API in API_Endpoints.Event_ID (load/delete/mandatory are client-side or via save; Save/Update map to POST/PUT under a different event ID). — Behavior inferable from API purposes; save APIs exist. |
| CHK-31 | gap | Nonblocking gap: Event has no API in API_Endpoints.Event_ID (load/delete/mandatory are client-side or via save; Save/Update map to POST/PUT under a different event ID). — Behavior inferable from API purposes; save APIs exist. |

| ID | Topic | Source A says | Source B says | Impact | Question for developer | Developer resolution |
|---|---|---|---|---|---|---|
| CONFLICT-001 | Channel dropdown values | dr-page On-Load Operation > Default Data (L156-165): "The valid TMT contact channels are Email, and SMS. Other contact channels (LINE and T-Connect) will be managed in the CareCenter system" | item-desc UI_Components Channel (L24): populate "T-Connect", "Email" and "TMT LON"; enum T_CONNECT,EMAIL,TMT_LON | The Channel options, and which channels need a template on Save, differ by source. | Which channel values does the Channel dropdown offer? | Dropdown offers Email and SMS (DR authoritative). Item_Desc CMP-018 and API-002 enum (T_CONNECT, EMAIL, TMT_LON) are an outdated draft; LINE/T-Connect handled in CareCenter. |
| CONFLICT-002 | Activity Day allowed range and length | dr-page Validations (Frontend Check) L178-185: value between -30 and 30, max 2 digits, range -30; item-desc Activity Day (L25): -1 to -30 for Service Followup, 1 to 30 for Contact Process | item-desc Activity Day (L25): length 5, range -365 to 365; dr-page Submit Validations: range defined in backend; ERR0039 reused for Service Follow-up range | Cannot define the numeric validation and the error shown for out-of-range Activity Day. | What are the allowed Activity Day range, max digits and sign rule for Service Follow-up? | Activity Day range -30 to 30 excluding 0 (ERR0039). Negative (-1..-30) = days before due date/event (Service Follow-up); positive (1..30) = after/advance (Appointment Confirmation) per Item_Desc CMP-019. Max 2 digits excluding minus sign; UI string up to 3 chars. -365..365 / length 5 is only the DB column constraint (INTEGER in tb_t_act_contact_channel_detail); business validation on this screen is -30..30. |
| CONFLICT-003 | Contact Process dropdown values | dr-page Common On-Load Details (L172-177): Contact process dropdown populated as: Service Follow-up | item-desc Contact Process (L23): "Service Followup" and "Appointment Confirmation"; enum SERVICE_FOLLOW_UP,APPOINTMENT_CONFIRMATION | Number of selectable processes and their Activity Day rules differ. | Which Contact Process values does the dropdown offer? | Contact Process dropdown offers both Service Follow-up (SERVICE_FOLLOW_UP) and Appointment Confirmation (APPOINTMENT_CONFIRMATION) per tb_m_act_contact_process, API-006, CMP-017, API-002 enum. DR statement 'populated as Service Follow-up' is the default selected value on load for Periodic Maintenance, not the sole option. |
| CONFLICT-004 | Initial-mode enablement of Service & Repair Inspection controls | dr-page Screen Mode Initial Mode (b): Repair/Inspection Code dropdowns, Mandatory checkboxes, Add Row and Delete Row are disabled | dr-page On-Load Enable/Disable (L166-171): Inspection Code, Contact Process, Channel, Activity Day enabled; Add/Delete/Save enabled per permissions; button-state table: Add/Delete enabled | Unclear whether TMT can add inspection rows on first load or must enter another mode first; and what enters Add Mode. | Are the inspection grid controls enabled on initial load, and what action switches to Add Mode? | On first load Add Row, Delete Row icon, Save are ENABLED (subject to role). Existing rows: Repair/Inspection Code DISABLED, Description DISABLED, Mandatory checkbox ENABLED (toggle sets row status UPD); Contact Channel grid Contact Process, Channel, Activity Day ENABLED. Add Row (CMP-016 or CMP-020) appends a blank row with Status=ADD where Repair/Inspection Code is ENABLED and selectable. |
| CONFLICT-005 | Activity Name and Customer Type fields | dr-page Validations (Frontend Check) and Item_Desc Save description: validate Activity Name (non-empty, max length) and Customer Type | item-desc UI_Components and API request: no Activity Name or Customer Type field exists | Unknown whether these inputs exist on the screen and what is sent on Save. | Do Activity Name and Customer Type belong on this screen? If yes, specify type, length and mandatory. | Activity Name and Customer Type are NOT on this screen. Activity is fixed by Activity Type radio (PERIODIC_MAINTENANCE). No UI component, DB column in tb_t_act_activity_setup, or API-002 field exists. Mentions in DR frontend check and Save (CMP-022) are copy-paste boilerplate from WCRM010302; to be removed from the DR. |
| CONFLICT-006 | Set Template button and template rules | dr-page Button Settings, Set Template Operation (L238-266) and ERR0024: Set Template button; SMS (Thai 70/English 160) and Email (subject, message) templates required before Save; message mentions Email/SMS/Line OA | item-desc: no Set Template component, event, or API; API Request has no template fields | Save cannot be completed for Email/SMS channels without knowing whether template capture is in scope and how it is persisted. | Is Set Template in scope for this screen, and how are templates saved (API/fields)? | Set Template is OUT OF SCOPE for WCRM010301. Template maintenance is managed centrally via CareCenter/Template Master. The Set Template button, modal spec (SMS 70/160, Email subject/message, preview) and ERR0024 should be removed from the DR to align with Item_Desc, API_Details, Data_Map. |

## Workbooks

- Item_Desc_*: `Item_desc_Periodic_Maintenance(Activity_Master_Maintenance)_TMT_301 (3) (1).xlsx`
- API_Data_Map_Details_*: `API_Details_Periodic_Maintenance(Activity_Master_Maintenance)_TMT_3013.xlsx`
- DATA_MAP_*: `Data_Map_Periodic_Maintenance(Activity_Master_Maintenance)_TMT (2) (2) (1) (2) 1 (1) (1).xlsx`

## Missing from attachments

- UX Design section
- UX Design screen image

## Review complete

All comparisons and recorded answers are complete (completed at 2026-11-30T09:34:32.012Z).


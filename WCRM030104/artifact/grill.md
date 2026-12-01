# Grill: WCRM030104

**Status:** `agreed`
**DR page:** [WCRM030104] Vehicle Information Section
**URL:** https://tdem.atlassian.net/wiki/spaces/TC1/pages/1719304300/WCRM030104+Vehicle+Information+Section
**Version:** 51
**Attachments:** `image-20261104-124208.png` v1, `Item_Desc_Vehicle_Information_Section.xlsx` v1, `API_Data_Map_Details_Vehicle_Information_Section.xlsx` v1, `DATA_MAP_WCRM030104_Vehicle_Information_Section.xlsx` v1

This is the full scope identified from the DR: screen, fields, actions, APIs, and validation rules.
Agree it once. Both contracts are written from this file. Do not create a second grill.

## Screen logic

**Objective:** The Vehicle Detail pop-up allows users to view and update selected vehicle information. Certain vehicle-related fields are editable, while other details are displayed as read-only. The pop-up also provides access to vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information associated with the selected vehicle.

**Pre-condition:** - User shall log in through TASC / Microsoft login and open the CRM application.
- User shall have authorization to access the Customer screen and Vehicle Detail information.
- A vehicle shall be selected in the Vehicle Information section of the Customer View screen before the user clicks the View Vehicle Detail icon.

**Post-condition:** - When the user closes the pop-up, the system shall return to the Customer View screen.
- After click on Save Vehicle Information button, can save the vehicle information entered by the user.

## Screens to build (UX Design only)

| Task | Screen | Image |
|---|---|---|
| UX-001 | Screen UX | `image-20261104-124208.png` |

## Screen modes

| Mode | Section | Description |
|---|---|---|
| Edit Mode | Pop-up Header | The system shall display the modal title "Edit Vehicle Information" on the left. The right side of the header shall display the Selected Vehicle context (License Plate & Province code), Vehicle Information shall display the selected vehicle’s License Plate and Province. If the selected vehicle is a KINTO subscription vehicle, the system shall also display the KINTO indicator. The header shall also contain the Close icon button. |

## Fields (page + Item_Desc)

| Field | Section | Source |
|---|---|---|
| License Plate / Province | Vehicle Information | item-desc:ui-components |
| VIN / Chassis | Vehicle Information | item-desc:ui-components |
| Series | Vehicle Information | item-desc:ui-components |
| Maker / Brand | Vehicle Information | item-desc:ui-components |
| Model | Vehicle Information | item-desc:ui-components |
| Model Code | Vehicle Information | item-desc:ui-components |
| Color / Year | Vehicle Information | item-desc:ui-components |
| Latest Mileage | Vehicle Information | item-desc:ui-components |
| Vehicle Usage Type | Vehicle Information | item-desc:ui-components |
| Registration Date | Vehicle Information | item-desc:ui-components |
| Latest Service Date | Vehicle Information | item-desc:ui-components |
| Average Mileage per Day | Vehicle Information | item-desc:ui-components |
| AFI Expiry Date | Vehicle Information | item-desc:ui-components |
| AFI Service Interval | Vehicle Information | item-desc:ui-components |
| Warranty Expiry | Vehicle Information | item-desc:ui-components |
| Toyota Care Package | Vehicle Information | item-desc:ui-components |
| Province | Vehicle Information | item-desc:ui-components |
| Fuel Type | Vehicle Information | item-desc:ui-components |
| Delivery Date | Vehicle Information | item-desc:ui-components |
| Vehicle Age | Vehicle Information | item-desc:ui-components |
| AFC Expiry Date | Vehicle Information | item-desc:ui-components |
| Customer Group | Vehicle Information | item-desc:ui-components |
| T-Connect | Connected Services & Membership | item-desc:ui-components |
| T-Connect Member Name | Connected Services & Membership | item-desc:ui-components |
| Alive X | Connected Services & Membership | item-desc:ui-components |
| Alive X Member Name | Connected Services & Membership | item-desc:ui-components |
| Alive X Member Code | Connected Services & Membership | item-desc:ui-components |
| TCFR+ Participation Status | Connected Services & Membership | item-desc:ui-components |
| TCFR+ Participation Date | Connected Services & Membership | item-desc:ui-components |
| TCFR+ Tier Status | Connected Services & Membership | item-desc:ui-components |
| Tier Received Date | Connected Services & Membership | item-desc:ui-components |
| Tier Upgrade Service Visit Progress | Connected Services & Membership | item-desc:ui-components |
| Policy No. | Insurance Information | item-desc:ui-components |
| Insurance Type | Insurance Information | item-desc:ui-components |
| Insurance Company | Insurance Information | item-desc:ui-components |
| Coverage Start Date | Insurance Information | item-desc:ui-components |
| Insurance Expiry Date | Insurance Information | item-desc:ui-components |
| Legal Owner | Insurance Information | item-desc:ui-components |
| Expand All / Hide All | Action Buttons | item-desc:ui-components |
| Close | Action Buttons | item-desc:ui-components |
| Hide/Expand Section Arrow | Vehicle Information | item-desc:ui-components |
| Hide/Expand Section Arrow | Connected Services & Membership | item-desc:ui-components |
| Hide/Expand Section Arrow | Insurance Information | item-desc:ui-components |

## Actions / buttons / events

| Action | State / note | Source |
|---|---|---|
| EVT_001 OnLoad | System opens the Vehicle Detail popup, retrieves the selected vehicle detail dataset, and renders Vehicle Information, Connected Services & Membership, and Insu | item-desc:ui-events |
| EVT_002 Click | System toggles all collapsible sections between expanded and collapsed states. | item-desc:ui-events |
| EVT_003 Click | System toggles the Vehicle Information section visibility. | item-desc:ui-events |
| EVT_004 Click | System toggles the Connected Services & Membership section visibility. | item-desc:ui-events |
| EVT_005 Click | System toggles the Insurance Information section visibility. | item-desc:ui-events |
| EVT_006 Navigate | System closes the Vehicle Detail popup and returns focus to the originating Customer View screen. | item-desc:ui-events |

## APIs (from workbook)

- API-001 (api-map:API_EndPoints)

## UX images (UX Design section only)

- `image-20261104-124208.png` (Screen UX)

## Figma design (UI is generated from it through the Figma Dev Mode MCP server)

| File key | Node id | Link | Source |
|---|---|---|---|
| `YOzP9s2yKCJr4yf6XlNPAO` | `16837:41250` | https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=16837-41250&t=BTKbRLnFZRovzqjd-0 | dr-page:UX Design |

## Access

| Role | Screen Access |
| --- | --- |
| TMT | Y |
| DLR-Admin | Y |
| DLR-Manager | Y |
| DLR-Users(Staff) | Y |

## Validation rules

Stored once on this grill. The UI contract and the API contract copy this list. They do not keep a second copy.

| Rule | Message | Source |
|---|---|---|
| ON_Load: Unable to retrieve Vehicle data during page load. | Unable to retrieve data during page load. | dr-page:Validation Rules (Error Messages) |
| ON_Load: User is not authenticated or is not permitted to open the function. | Access denied. | dr-page:Validation Rules (Error Messages) |
| Save: User clicks Save without modifying any editable data. | No Changes to Save. | dr-page:Validation Rules (Error Messages) |
| Close / Navigate: User attempts to leave after changing editable vehicle information without saving. | Changes have been made. Do you wish to proceed? | dr-page:Validation Rules (Error Messages) |
| Save: Vehicle information is saved successfully. | Record save successfully. | dr-page:Validation Rules (Error Messages) |
| Save: An unexpected system error occurs during save. | An unexpected error occurred, please contact administrator. | dr-page:Validation Rules (Error Messages) |
| Save: License Plate is blank. | {field} is required. | dr-page:Validation Rules (Error Messages) |
| Save: Province is blank. | {field} is required. | dr-page:Validation Rules (Error Messages) |
| Save: License Plate exceeds the configured maximum 10 characters length. | {field} must not exceed {max} characters. | developer-decision-005 (corrects dr-page L142) |
| Save Vehicle Information: Selected Sub-Category is not valid for the selected Customer Group. | Sub-Category does not match the selected Customer Group. | dr-page:Validation Rules (Error Messages) |
| Format Checking: The Vehicle Detail pop-up contains display and editable both fields. |  | dr-page:⬆ Pre-Submit Validations (Frontend Check) |
| Mandatory Selection Validation: The pop-up is opened for the selected vehicle from Customer View and allowed to open, edit, and view the screen. |  | dr-page:⬆ Pre-Submit Validations (Frontend Check) |
| User Permission / Access Validation: Access to the Vehicle Detail pop-up shall follow role-based access control rules defined in NEW CRM. Only authorized users shall be allowed to open, edit, and view the screen. |  | dr-page:Post-Submit Validations (Business Validations) |
| Referential Integrity Checks: The system shall retrieve and display information for the currently selected vehicle from the Customer View screen; if the related customer, vehicle, or insurance data cannot be retrieved, the system shall stop the load and show the applicable screen-specific error from Validation Rules. |  | dr-page:Post-Submit Validations (Business Validations) |
| Operation Flow Check: The Vehicle Detail pop-up shall open only from the View Vehicle Detail icon for the selected vehicle. |  | dr-page:Post-Submit Validations (Business Validations) |
| Business Rule Validation: If the vehicle is not enrolled in a service or membership program, the corresponding participation status shall indicate non-participation. Membership information shall be displayed only when enrolment information is available. |  | dr-page:Post-Submit Validations (Business Validations) |

## Conflict and ambiguity review

Complete each comparison after reviewing all listed evidence. Record each discrepancy below with both source locators, impact, a direct question, and the developer's answer. The grill is marked agreed automatically when every comparison is checked and every recorded conflict and decision has an answer.

| ID | Comparison | Required cross-check | Status |
|---|---|---|---|
| dr_vs_ux | DR page vs UX images | Fields, labels, defaults or sample values, required markers, sections, actions, messages, and navigation destinations | checked |
| dr_vs_item_desc | DR page vs Item_Desc | Fields, control types, mandatory flags, defaults, actions/events, and event outcomes | checked |
| api_map_vs_data_map | API_Data_Map_Details vs DATA_MAP | API IDs, operation names, event associations, request/response fields, and data mappings | checked |
| rules_vs_workbook | DR rules vs workbook behavior | Validation/business rules against mandatory flags and UI event behavior | checked |
| flow_consistency | Flow consistency | Screen modes, post-conditions, and event success/failure paths against each other | checked |

Automated cross-check candidates: **9** (see `raw/digest.md` › Cross-check candidates). Every candidate needs a persisted disposition before the grill can be agreed.

### Cross-check candidate dispositions

| Candidate | Disposition | Record |
|---|---|---|
| CHK-01 | conflict | Conflict CONFLICT-007 |
| CHK-02 | conflict | Conflict CONFLICT-006 |
| CHK-03 | conflict | Conflict CONFLICT-001 |
| CHK-04 | dismissed | Action Buttons in Item_Desc is a control grouping equivalent to the DR Action Area; the underlying controls and purpose align. |
| CHK-05 | conflict | Conflict CONFLICT-004 |
| CHK-06 | gap | Blocking gap: What are the exact response property names for the Province and Sub-Category option value and display label? The sources identify tb_m_crm_province.PRV_CD/PRV_DESC and VEH_TYP/Vehicle Category Description, but no JSON response schema for API_WCRM030104_003 or _005; these names are needed to bind dropdown labels and submitted codes. — The dropdowns cannot reliably display option labels or submit the correct codes without response property names; the API workbook has no response schema for the user-specified selector endpoints. |
| CHK-07 | conflict | Conflict CONFLICT-004 |
| CHK-08 | gap | Nonblocking gap: Should the UI show API-only HTTP error messages ERR0026, ERRD0010401, and ERRD0010402? — The DR documents a general retrieval-failure path; exact HTTP wording and partial-section retry behavior are optional technical details that do not alter the successful journey. |
| CHK-09 | dismissed | EVT_002 through EVT_005 document Expand All/Hide All and each section toggle; Save is additionally defined by developer-decision-001 as EVT_WCRM030104_016. |

| ID | Topic | Source A says | Source B says | Impact | Question for developer | Developer resolution |
|---|---|---|---|---|---|---|
| CONFLICT-001 | Connected Services & Membership section vs DR/UX section structure | Item_Desc.md L23-L32: T-Connect and Alive X components are in section "Connected Services & Membership"; L34-L38 TCFR+ components use that same section. | DR page L59-L64 and UX-001 image: the displayed sections are Vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information; no Connected Services & Membership section is shown. | The section structure and placement of connected-service and membership fields are not aligned across requirements and design. | Should the screen follow the DR/UX sections or retain the Item_Desc Connected Services & Membership section and its separate fields? | Use the current five DR/UX sections: Vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information. Connected Services & Membership is deprecated; its attributes move as specified in the developer's scope answer. Do not recreate a separate Connected Services & Membership section. |
| CONFLICT-002 | Editability and mandatory state of vehicle fields | DR page L59, L209-L227: License Plate, Province, Customer Group, and Sub-Category are editable; License Plate and Province are mandatory. UX-001 visibly shows plate/province required markers and editable controls for these fields and the two selectors. | Item_Desc.md L7 and L28 marks License Plate / Province and Customer Group as Display Field, non-editable and non-mandatory; DR page L341 also says all Vehicle Information fields remain display-only after successful load. | The field permissions and required checks determine whether users can update vehicle records and what Save validates. | Which rule is correct for License Plate, Province, Customer Group, and Sub-Category: editable as specified in the DR/UX, or display-only as stated in Item_Desc and the DR success behavior? | Only License Plate (required), Province (required), Customer Group (optional), and Sub-Category (optional; dependent on Customer Group and cleared when Customer Group changes) are editable. All other Vehicle Information fields and all other sections are display-only. |
| CONFLICT-003 | Initial expanded/collapsed state of detail sections | DR page L59 and L159 and Item_Desc.md L41-L43: sections are collapsed by default. | UX-001 image: Vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information are all visibly expanded in the supplied design. | The initial popup state differs and affects the first view and user navigation. | Should the popup open with all sections collapsed as specified in the DR/Item_Desc, or expanded as shown in UX-001? | All five sections are collapsed by default; each section has an individual arrow, and Expand All/Hide All controls all sections. |
| CONFLICT-004 | API identifier mismatch between endpoint and DATA_MAP | API_Data_Map_Details.md L7 identifies the GET endpoint as API-001. | DATA_MAP.md L7 and L73-L134 identify the entity and field mappings as API_WCRM030104_001. | The API-to-entity/field mapping cannot be linked by a common identifier without an explicit crosswalk. | What is the canonical API identifier or crosswalk between API-001 and API_WCRM030104_001? | Use canonical API_WCRM030104_001 through API_WCRM030104_005 identifiers. API-001 etc. are shorthand only; API_WCRM030104_001 is the canonical read API and _002 is the canonical save API. |
| CONFLICT-005 | Editable-field API maxima conflict with DR and DATA_MAP storage lengths | developer-decision-001: PUT body specifies licensePlate max 20, provinceCode max 10, customerGroupCode max 20, and subCategoryCode max 100, mapped respectively to RGN_NO, RGN_PRV_CD, CUST_OWN_CD, and VEH_TYP. | dr-page L142 specifies License Plate max 5; DATA_MAP.md L11-L67 specifies RGN_NO VARCHAR(10), RGN_PRV_CD VARCHAR(5), CUST_OWN_CD VARCHAR(15), and VEH_TYP VARCHAR(2). | The stated accepted input lengths exceed some mapped storage lengths and conflict with the DR plate limit; save may reject or lose values unless validation or transformation rules are clarified. | For the write fields, do the DATA_MAP column lengths need to be increased to support the developer-stated API maxima, or should the API maxima be reduced to the current storage limits? License Plate also conflicts with the DR's 5-character limit. If a transformation is intended, specify it; otherwise longer accepted values cannot be stored without truncation or rejection. | The DATA_MAP storage widths are authoritative; do not expand storage. API and validation maxima are: License Plate licensePlate max 10 for RGN_NO VARCHAR(10), correcting DR ERR0002 from 5 to 10; Province provinceCode max 5 for RGN_PRV_CD VARCHAR(5); Customer Group customerGroupCode max 15 for CUST_OWN_CD VARCHAR(15); Sub-Category subCategoryCode max 2 for VEH_TYP VARCHAR(2). The subCategoryCode request transmits the enum code, not the label. |
| CONFLICT-006 | Active component scope and legacy Item_Desc inventory | Item_Desc.md L5-L49 contains 43 CMP_VIS_* component IDs, including Connected Services & Membership, and does not contain CMP_WCRM030104_001..058 or the Cancel/Save controls. | DR page L52-L76, L158-L202 and UX-001 show five current sections, selected-vehicle context/KINTO, a Customer View popup trigger, section arrows, Expand All/Hide All, Cancel and Save; the developer specified active scope CMP_WCRM030104_001..058 and exclusions. | Without applying the current scope correction, the deprecated Item_Desc section and fields absent from the current design could be carried into scope, while current DR/UX controls and aliases could be omitted. | Which component inventory controls the current screen scope and how should legacy Item_Desc names be mapped or excluded? | Apply the developer-specified active scope CMP_WCRM030104_001..058 across Vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information. Include the View Vehicle Detail trigger, selected-vehicle context card (plate/province and KINTO indicator), individual section arrows, Expand All/Hide All, Cancel, and Save. Use the current DR/UX labels and workbook labels as aliases where they align. Connected Services & Membership is deprecated; move only the attributes identified for the current sections and exclude deprecated/backend-only/legacy fields. Do not invent a per-field CMP_WCRM030104-to-CMP_VIS_* identifier crosswalk; the downloaded Item_Desc uses CMP_VIS_* IDs. |
| CONFLICT-007 | Save control and event missing from Item_Desc | DR page L64, L67, L200 and UX-001 show Save / Save Vehicle Information as an available popup action. | Item_Desc.md L45-L49 lists Expand All/Hide All, Close and section arrows, and L53-L60 has no Save event; developer-decision-001 specifies PUT API_WCRM030104_002 and EVT_WCRM030104_016. | Save must be represented in the active scope and connected to the specified write operation despite its omission from the downloaded component/event sheet. | Is Save in scope even though the downloaded Item_Desc omits its component and event? | Yes. Save is in scope and uses PUT /api/v1/customers/{customerId}/vehicles/{vinNo}, canonical API_WCRM030104_002, event EVT_WCRM030104_016, with the body mappings and constraints recorded in developer-decision-001. |

### Developer decisions (answers to gap questions)

Each is cited in the contracts as its `developer-decision-NNN` source.

| Source id | Gap question | Developer answer |
|---|---|---|
| developer-decision-001 | What write API and request mapping saves the editable vehicle fields? The DR and UX include Save, but Item_Desc has no save component/event and the API workbook defines only a read-only GET. Provide the write endpoint/payload, or confirm Save is out of scope and specify the required DR/UX correction. | Save is in scope: PUT /api/v1/customers/{customerId}/vehicles/{vinNo}, canonical API_WCRM030104_002, event EVT_WCRM030104_016. Body: licensePlate -> tb_m_crm_gen_vehicle.RGN_NO (required, max 20, regex ^[ก-๙A-Za-z0-9\-\s]+$); provinceCode -> RGN_PRV_CD (required, max 10); customerGroupCode -> CUST_OWN_CD (nullable, max 20); subCategoryCode -> VEH_TYP (nullable, max 100). |
| developer-decision-002 | What is the complete read-side contract for the DR/UX fields and selectors: does the retrieval API return the Sales and Used Car properties mapped in DATA_MAP, and what master-data source supplies Province, Customer Group, and dependent Sub-Category options? | Read API is canonical API_WCRM030104_001 GET /api/v1/customers/{customerId}/vehicles/{vinNo}; optional includeTcfrInfo, includeSalesInfo, includeUsedCarInfo, and includeInsuranceInfo flags are true. It supplies the listed section data and covers all required mapped fields. Dropdowns: Province API_WCRM030104_003, Customer Groups API_WCRM030104_004, dependent Sub-Categories API_WCRM030104_005; sub-categories refetch on Customer Group change (EVT_WCRM030104_005). |
| developer-decision-003 | Apply the developer-specified active component scope CMP_WCRM030104_001..058 and source-derived labels, aliases, placements, and exclusions | Use the supplied active scope range CMP_WCRM030104_001..058 across five sections; do not invent a per-field crosswalk to the workbook CMP_VIS_* IDs. Vehicle Information labels: License Plate, Province, VIN / Chassis, Maker / Brand, Series, Model, Exterior Color, Interior Color, Fuel Type, Delivery Date, Vehicle Age, Registration Date, Vehicle Usage Type, Last Service Mileage, Average Mileage per Day, Latest Service Date, AFC Expiry Date, Customer Group, Sub-Category. Item_Desc aliases include License Plate / Province split into editable License Plate and Province; Latest Mileage shown as Last Service Mileage. Item_Desc Color / Year is not a combined UX label; the image shows Exterior Color and Interior Color and no production-year field. TCFR+ Information: Join Status, Join Flag, Join Date, PM Service for Upgrade (Times), Tier Status, Tier Received Date, Service Intervals and Rewards popup; aliases from Item_Desc are TCFR+ Participation Status to Join Status, TCFR+ Participation Date to Join Date, TCFR+ Tier Status to Tier Status, and Tier Upgrade Service Visit Progress to PM Service for Upgrade. Sales Information: Sale Dealer Code and Name, Sale Branch Code and Name, Salesman Code, Salesman Name, Delivery Date, Alive X Member Code, AFC Extension Status, Customer Condition, Remarks; Alive X Member Code is moved from deprecated Connected Services & Membership. Used Car Information: UC Dealer Code and Name, Used Car Branch Code and Name, Salesman Name, UC Delivery Date, AFC Expired Date for Used Car. Insurance Information: Insurance Company, Policy No., Policy Type, Insurance Class, Garage Type, Vehicle Code, Effective From, Effective To; Item_Desc aliases are Insurance Type to Policy Type, Coverage Start Date to Effective From, and Insurance Expiry Date to Effective To. Include the View Vehicle Detail popup trigger, title and selected-vehicle context card with plate/province and KINTO indicator, individual arrows, Expand All/Hide All, Cancel, and Save. All five sections start collapsed. Exclude the deprecated Connected Services & Membership section and its standalone T-Connect, T-Connect Member Name, Alive X status/member name, and other fields not represented in the current DR/UX; also exclude Item_Desc Model Code, AFI Expiry Date, AFI Service Interval, Warranty Expiry, Toyota Care Package, and Legal Owner because they are absent from the current five-section design. Sources: Item_Desc.md L5-L49, raw/page.md L52-L76 and L158-L324, and UX-001 image. |
| developer-decision-004 | Record developer-supplied selector API routes and available source/dependency evidence for API_WCRM030104_003..005 | API_WCRM030104_003 is GET /api/v1/master/provinces; its source is tb_m_crm_province with value PRV_CD and display PRV_DESC per Item_Desc.md L23 and DATA_MAP.md L35. API_WCRM030104_004 is GET /api/v1/master/customer-groups; customer group options use key/value as specified by the developer, with CUST_OWN_CD referring to Customer Master in DATA_MAP.md L34-L35. API_WCRM030104_005 is GET /api/v1/master/customer-groups/{customerGroupId}/sub-categories; its options depend on the selected group, refetch on group change, and the previous sub-category is cleared on change. DATA_MAP.md maps subCategory to VEH_TYP and Vehicle Category Description and identifies Code Master; exact JSON response property names are not present in the workbook and remain open. |
| developer-decision-005 | Revise developer-decision-001's editable-field maxima to the authoritative storage widths without expanding storage | Final request limits: licensePlate max 10 mapped to RGN_NO VARCHAR(10); provinceCode max 5 mapped to RGN_PRV_CD VARCHAR(5); customerGroupCode max 15 mapped to CUST_OWN_CD VARCHAR(15); subCategoryCode max 2 mapped to VEH_TYP VARCHAR(2). DR ERR0002 License Plate max is corrected from 5 to 10. The subCategoryCode request transmits enum code, not label. |
| developer-decision-006 | What are the exact response property names for the Province and Sub-Category option value and display label? The sources identify tb_m_crm_province.PRV_CD/PRV_DESC and VEH_TYP/Vehicle Category Description, but no JSON response schema for API_WCRM030104_003 or _005; these names are needed to bind dropdown labels and submitted codes. | API_WCRM030104_003 returns root array provinces with camelCase service properties provinceCode and provinceName. API_WCRM030104_004 returns root array customerGroups with customerGroupCode and customerGroupName. API_WCRM030104_005 returns root array subCategories with subCategoryCode and subCategoryName. These are service properties; DB column names are not exposed. The API_WCRM030104_005 request transmits the subCategoryCode enum code, not the label. |

## Workbooks

- Item_Desc_*: `Item_Desc_Vehicle_Information_Section.xlsx`
- API_Data_Map_Details_*: `API_Data_Map_Details_Vehicle_Information_Section.xlsx`
- DATA_MAP_*: `DATA_MAP_WCRM030104_Vehicle_Information_Section.xlsx`

## Review complete

All comparisons and recorded answers are complete (completed at 2026-11-30T08:47:33.305Z).


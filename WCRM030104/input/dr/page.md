# [WCRM030104] Vehicle Information Section

**Field**| **Value**  
---|---  
Function Name| Vehicle Information Section  
Document Status| PM1-8236d56a7c-fc65-3da0-a04c-09e5a083210eSystem Jira  
Created By|   
Created Date| Aug 24, 2026  
Legacy Function ID| N/A  
  
##  Revision History

**S. No.**| **Version No.**| **Revised For**| **Updated By**| **Updated Date**| **Reviewed By**| **Reviewed Date**  
---|---|---|---|---|---|---  
1| v1.0| Initial DRD for client review|  | Aug 24, 2026|  |   
2| v1.1| Feedback incorporated|  | |  |   
3| v1.2| Feedback incorporated|  | |  |   
4| v1.3| Updated sections and fields to align with new UI layout (TCFR+, Sales, and Used Car Information)|  |  |  |   
  
##  Objective

The **Vehicle Detail** pop-up allows users to view and update selected vehicle information. Certain vehicle-related fields are editable, while other details are displayed as read-only. The pop-up also provides access to vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information associated with the selected vehicle.

##  Pre-condition

  * User shall log in through TASC / Microsoft login and open the CRM application.

  * User shall have authorization to access the Customer screen and Vehicle Detail information.

  * A vehicle shall be selected in the Vehicle Information section of the Customer View screen before the user clicks the View Vehicle Detail icon.




##  Post-condition

  * When the user closes the pop-up, the system shall return to the Customer View screen.

  * After click on Save Vehicle Information button, can save the vehicle information entered by the user.




##  Display Order

**Section**| **No.**| **Field Name**| **Order (ASC / DESC)**  
---|---|---|---  
NA| NA| NA| NA  
  
##  Access Control

**Role**| **Screen Access**  
---|---  
TMT| Y  
DLR-Admin| Y  
DLR-Manager| Y  
DLR-Users(Staff)| Y  
  
**Note:** Screen is accessible as per the role assignment through  TopServ **Role Master** page for creating roles and an **Assign Screen to Role** page for mapping roles to screens. Therefore, any user assigned to a role that has permission to access this screen will be able to access it.

TMT user can have access to this screen if login with specific Dealer and Branch so it will show Activities of login dealer.

##  Button Settings

###  Screen Mode

**Screen Mode No.**| **Screen Mode**| **Section No.**| **Section**| **Description**  
---|---|---|---|---  
1| Edit Mode| a.| Pop-up Header| The system shall display the modal title **" Edit Vehicle Information"** on the left. The right side of the header shall display the Selected Vehicle context (License Plate & Province code), Vehicle Information shall display the selected vehicle's License Plate and Province. If the selected vehicle is a KINTO subscription vehicle, the system shall also display the **KINTO** indicator. The header shall also contain the**** Close icon button.  
| | b.| Vehicle Information| The system shall display the selected vehicle details when the Vehicle Detail pop-up is opened. This section shall be collapsed by default, and the user may expand or collapse it. The screen is editable for the allowed Vehicle Information fields: License Plate, Province, Customer Group, and Sub-Category.  
 |  | c.| TCFR+ Information| The system shall display TCFR+ membership/enrollment details for the selected vehicle. This section shall be collapsed by default, and the user may expand or collapse it. The fields in this section shall remain display-only.  
 |  | d.| Sales Information| The system shall display sales-related details for the selected vehicle, including sale dealer, branch, salesman, delivery date, and related sales information. This section shall be collapsed by default, and the user may expand or collapse it. The fields in this section shall remain display-only.  
 |  | e.| Used Car Information| The system shall display used-car transaction details for the selected vehicle, if applicable. This section shall be collapsed by default, and the user may expand or collapse it. The fields in this section shall remain display-only.  
 |  | f**.**|  Insurance Information| The system shall display insurance information for the selected vehicle. This section shall be collapsed by default, and the user may expand or collapse it. The fields in this section shall remain display-only.  
 |  | g.| Action Area| The system shall provide Expand All / Hide All to expand or collapse all sections simultaneously, Close to exit the pop-up and return to the Customer View screen and Save Vehicle Information to save editable vehicle information entered by the user.  
  
**Button State:** E = Enable, - = Not Available, D = Disable.

**Mode/Section**| **Expand All / Hide All**| **Hide/Expand Section Arrow**| **Close**| **Save Vehicle Information**|   
---|---|---|---|---|---  
1.a| **-**|  - | E| **-**| 

  *  

  
1.b| -| E| -| -|   
1.c| -| E| -| -|   
1.d| -| E| -| -|   
1.e| -| E| -| -|   
1.f| -| E| -| -|   
1.g| E| -| E| E|   
  
##  Menu Path

**No.**| **Menu Name**  
---|---  
1| TASC login page -> TASC Application List Page -> CRM Application -> Main Menu > Customer > Customer Search > Search Result (Customer Name Hyperlink) -> Customer View > Vehicle Information (Edit Icon)  
  
##  Screen Flow

  1. User logs in through the TASC / Microsoft login screen.




  2. User lands on TASC Application List Page and opens the CRM application from the Apps dashboard.  




  3. When the user enters a License Plate No. in Quick Search on the Dashboard, the system navigates to the Customer Search screen




  4. Customer Search screen will be displayed.




  5. On clicking Customer Name hyperlink, Customer View screen will be displayed with selected Activity Follow-up tab.




  6. When user clicks on edit icon in the Vehicle Information section, The vehicle Detail pop-up screen for the selected vehicle will be shown.




  7. when we click on "Service Interval & Rewards" button, this popup will be shown.




##  UX Design

URL: [Toyota | TopsCRM Design - Figma](https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=16837-41250&t=BTKbRLnFZRovzqjd-0)

#  Item Description

Please refer sheet **Item_Desc** as attached.

#  Screen API Details

Please refer sheet **API_Details**.

#  Data Map

Please refer sheet **DATA_MAP**.

##  Validation Rules (Error Messages)

### Common Messages (Errors, Warnings, and Information)

**S. No.**| **Event**| **Cause**| **Type**| **Message ID**| **Display Message**| **Action**  
---|---|---|---|---|---|---  
1| ON_Load| Unable to retrieve Vehicle data during page load.| Error| ERR0035| Unable to retrieve data during page load.| Do not display detail data. Display the error message and prevent page loading until data retrieval is successful.  
2| ON_Load| User is not authenticated or is not permitted to open the function.| Error| ERR0023| Access denied.| Do not display screen data.  
3| Save| User clicks Save without modifying any editable data.| Warning| WRN0001| No Changes to Save.| Do not submit the request.  
4| Close / Navigate| User attempts to leave after changing editable vehicle information without saving.| Warning| WRN0004| Changes have been made. Do you wish to proceed?| Ask for confirmation before discarding unsaved changes.  
5| Save| Vehicle information is saved successfully.| Information| INF0001| Record save successfully.| Display the confirmation and refresh the vehicle information.  
6| Save| An unexpected system error occurs during save.| Error| ERR0036| An unexpected error occurred, please contact administrator.| Do not confirm the save. Log the error and allow the user to retry.  
7| Save| License Plate is blank.| Error| ERR0001| {field} is required.| Select License Plate before saving.  
8| Save| Province is blank.| Error| ERR0001| {field} is required.| Select Province before saving.  
9| Save| License Plate exceeds the configured maximum 5 characters length.| Error| ERR0002| {field} must not exceed {max} characters.| Prevent submission until the value is within the allowed length.  
  
Common Error Link: <https://tdem.atlassian.net/wiki/spaces/TC1/pages/1642922005/Common+Error+-+Screens?xpis=eyJicmlkZ2UiOiJzbWFydExpbmtzIiwiaWQiOiIxNzg0ODgzMzE4OTEwIiwic291cmNlIjoiY29uZmx1ZW5jZSJ9>

### Screen Specific Errors

**S. No.**| **Event**| **Cause**| **Type**| **Message Id**| **Log Message**| **Action**  
---|---|---|---|---|---|---  
~~1~~| ~~Save Vehicle Information~~| ~~Selected Sub-Category is not valid for the selected Customer Group.~~| ~~Error~~| ~~ERRD0008206~~| ~~Sub-Category does not match the selected Customer Group.~~| ~~Clear or correct the Sub-Category selection and prevent submission until the mapping is valid.~~  
  
##  Operation Description

### ⬇️ 1. On-Load Operation

  1. **Default Data**



  * When the user clicks the **Edit Vehicle information** icon from the Vehicle Information section on the Customer View screen, the system shall open the Vehicle Detail pop-up for the currently selected vehicle.

  * The system shall retrieve and display information for the selected vehicle when the pop-up opens.

  * The system shall retrieve data for the following sections: **Vehicle Information** , **TCFR+ Information** , **Sales Information** , **Used Car Information** , and **Insurance Information**.

  * All sections shall be collapsed by default when the pop-up is opened.

  * The selected vehicle header shall display the license plate number and 2-digit province code of the selected vehicle.

  * The system shall retrieve and display the **KINTO** status of the selected vehicle. The **KINTO** indicator shall be refreshed when the selected vehicle changes.



  2. **Enable/Disable Controls**



  * The editable fields in the Vehicle Information section shall be enabled according to role-based access permission.

  * The following fields shall be editable: **License Plate** , **Province** , **Customer Group** , and **Sub-Category**.

  * All other Vehicle Information fields shall be display-only.

  * All fields in TCFR+ Information, Sales Information, Used Car Information, and Insurance Information shall be display-only.

  * The **Expand All / Hide All** control shall be enabled to expand or collapse all available detail sections simultaneously.

  * The **Hide/Expand Section Arrow** for each detail section shall be enabled to expand or collapse that section individually.

  * The **Save Vehicle Information** button shall be enabled for saving editable vehicle information.

  * The **Close** / **Cancel** action shall be enabled to close the pop-up and return the user to the Customer View screen.



  3. **Common On-Load Details**



  * Access to the Vehicle Detail pop-up shall follow role-based access control rules defined in NEW CRM.

  * The system shall display vehicle details for the currently selected vehicle from the Customer View screen.

  * The user may review Vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information after data retrieval completes successfully.

  * If customer, vehicle, TCFR+, sales, used car, or insurance information cannot be retrieved during pop-up initialization, the system shall show the applicable error message defined in Validation Rules.

  * If optional section data is not available, the system shall display blank values for the related fields and shall not block the user from reviewing other available sections.



  4. **Vehicle Detail Screen**




The Vehicle Detail pop-up consists of the following sections:

  1. Vehicle Information

  2. TCFR+ Information

  3. Sales Information

  4. Used Car Information

  5. Insurance Information

  6. Action Area


**S.No**| **Section**| **Default State**| **Field State**| **Operation**  
---|---|---|---|---  
1| Vehicle Information| Collapsed| Editable + Display-only| View selected vehicle details and update editable vehicle fields.  
2| TCFR+ Information| Collapsed| Display-only| View TCFR+ membership, join, tier, and service upgrade information.  
3| Sales Information| Collapsed| Display-only| View sales dealer, branch, salesman, delivery, AFC, customer condition, and remarks information.  
4| Used Car Information| Collapsed| Display-only| View used car dealer, branch, salesman, delivery date, and AFC expiry information, if available.  
5| Insurance Information| Collapsed| Display-only| View policy, insurance class, garage type, vehicle code, and effective period information.  
6| Action Area| Displayed| Enabled buttons| Expand/collapse all sections, save editable vehicle information, or close the pop-up.  
  
**5\. Action Buttons:**

**Action**| **Control Type**| **Default State**| **Operation Detail**  
---|---|---|---  
Expand All / Hide All| Icon / Button| Enabled| Allows the user to expand or collapse Vehicle Information, TCFR+ Information, Sales Information, Used Car Information, and Insurance Information simultaneously.  
Hide/Expand Section Arrow| Icon| Enabled for each section| Allows the user to expand or collapse an individual section without changing the state of other sections.  
Save Vehicle Information| Button| Enabled| Saves changes entered in editable Vehicle Information fields after validation is successful.  
Close / X| Icon / Button| Enabled| Closes the pop-up and returns the user to the Customer View screen. If unsaved changes exist, the system shall ask for confirmation before discarding changes.  
Cancel| Button| Enabled| Closes the pop-up and returns the user to the Customer View screen without saving changes. If unsaved changes exist, the system shall ask for confirmation before discarding changes.  
  
  6. **Vehicle Information**




Displays detailed information associated with the selected vehicle.

**Selected Vehicle:** Displays the license plate number and 2-digit province code of the selected vehicle.

**Field**| **Control Type**| **Mandatory**| **Operation Detail**  
---|---|---|---  
License Plate| Textbox| Yes| User may edit the vehicle license plate number. System shall validate mandatory entry and configured maximum length before save.  
Province| Dropdown| Yes| User may select the province associated with the vehicle license plate registration. System shall validate mandatory selection before save.  
VIN / Chassis| Display Field| NA| System shall display Vehicle Identification Number or chassis number.  
Maker / Brand| Display Field| NA| System shall display vehicle manufacturer or brand name.  
Series| Display Field| NA| System shall display vehicle series information.  
Model| Display Field| NA| System shall display vehicle model information.  
Exterior Color| Display Field| NA| System shall display vehicle exterior colour.  
Interior Color| Display Field| NA| System shall display vehicle interior colour.  
Fuel Type| Display Field| NA| System shall display vehicle fuel type.  
Delivery Date| Display Field| NA| System shall display vehicle delivery date.  
Vehicle Age| Display Field| NA| System shall display calculated vehicle age.  
Registration Date| Display Field| NA| System shall display vehicle registration date.  
Vehicle Usage Type| Display Field| NA| System shall display vehicle usage category.  
Last Service Mileage| Display Field| NA| System shall display last recorded mileage.  
Average Mileage per Day| Display Field| NA| System shall display average mileage travelled per day.  
Latest Service Date| Display Field| NA| System shall display most recent service date.  
AFC Expiry Date| Display Field| NA| System shall display AFC expiration date.  
Customer Group| Dropdown| No| User may select the customer group classification associated with the vehicle.  
Sub-Category| Dropdown| No| System shall display sub-categories filtered based on the selected Customer Group. User may select an applicable sub-category.  
  
**Business Rules**

  * License Plate and Province shall be mandatory when saving vehicle information.

  * Sub-Category values shall be filtered based on the selected Customer Group.

  * The selected Sub-Category must be valid for the selected Customer Group.

  * Display-only vehicle fields shall not be editable by the user.



  7. **TCFR+ Information**




Displays TCFR+ membership information associated with the selected vehicle.

**Sl. No.**| **Field**| **Control Type**| **Operation Detail**  
---|---|---|---  
1| Join Status| Display Field| System shall display the current TCFR+ membership enrollment status.  
2| Join Flag| Display Field| System shall display the current participation flag in the TCFR+ program, such as Active or Inactive.  
3| Join Date| Display Field| System shall display the date the customer enrolled in the TCFR+ program.  
4| PM Service for Upgrade (Times)| Display Field| System shall display the accumulated PM service visit count used for tier upgrade eligibility.  
5| Tier Status| Display Field| System shall display the current TCFR+ membership tier.  
6| Tier Received Date| Display Field| System shall display the date the current TCFR+ tier was assigned.  
7| Service Intervals and Rewards| Pop-Up| When the user clicks this button, a pop-up is displayed showing the customer's TCFR+ membership information, including membership status, current tier, PM stamp history, service milestones, and maintenance eligibility.  
  
**Business Rules**

  * TCFR+ information shall be displayed based on data received from integrated systems.

  * Membership status and tier information shall be displayed only when TCFR+ enrollment information is available.

  * PM Service for Upgrade (Times) shall display the accumulated service count used to determine tier upgrade eligibility.

  * Blank values shall be displayed when TCFR+ information is not available.



  8. **Sales Information**




Displays sales-related information associated with the selected vehicle.

**Sl. No.**| **Field**| **Control Type**| **Operation Detail**  
---|---|---|---  
1| Sale Dealer Code and Name| Display Field| System shall display dealer code and dealer name associated with the vehicle sale.  
2| Sale Branch Code and Name| Display Field| System shall display branch code and branch name where the vehicle was sold.  
3| Salesman Code| Display Field| System shall display the identifier of the salesperson responsible for the vehicle sale.  
4| Salesman Name| Display Field| System shall display the name of the salesperson responsible for the vehicle sale.  
5| Delivery Date| Display Field| System shall display the vehicle delivery date.  
6| AFC Expiry Date| Display Field| System shall display the AFC expiration date.  
7| AFC Extension Status| Display Field| System shall display the status indicating whether AFC coverage has been extended.  
8| Customer Condition| Display Field| System shall display the customer condition associated with the vehicle sales record.  
9| Remarks| Display Field| System shall display additional remarks related to the vehicle sale.  
  
**Business Rules**

  * Sales information shall be displayed based on sales data maintained in NEW CRM and integrated systems.

  * Salesman and dealer information shall be displayed when sales records are available for the selected vehicle.

  * AFC Extension Status shall indicate the current AFC extension status associated with the vehicle.

  * Remarks shall display additional sales-related information when available.

  * Blank values shall be displayed when sales information is not available.



  9. **Used Car Information**




Displays used car sales information associated with the selected vehicle.

**Sl. No.**| **Field**| **Control Type**| **Operation Detail**  
---|---|---|---  
1| UC Dealer Code and Name| Display Field| System shall display used car dealer code and dealer name associated with the vehicle transaction.  
2| Used Car Branch Code and Name| Display Field| System shall display used car branch code and branch name associated with the vehicle transaction.  
3| Salesman Name| Display Field| System shall display the name of the salesperson responsible for the used car transaction.  
4| UC Delivery Date| Display Field| System shall display the delivery date of the used vehicle transaction.  
5| AFC Expired Date for Used Car| Display Field| System shall display the AFC expiration date associated with the used vehicle.  
  
**Business Rules**

  * Used car information shall be displayed based on data maintained in NEW CRM and integrated systems.

  * Dealer, branch, and salesperson information shall be displayed when used car transaction records are available for the selected vehicle.

  * AFC Expired Date for Used Car shall display the AFC expiration date associated with the used vehicle.

  * Blank values shall be displayed when used car information is not available.



  10. **Insurance Information**




Displays insurance information associated with the selected vehicle.

**Sl. No.**| **Field**| **Control Type**| **Operation Detail**  
---|---|---|---  
1| Insurance Company| Display Field| System shall display the name of the insurance provider associated with the vehicle.  
2| Policy No.| Display Field| System shall display the insurance policy number.  
3| Policy Type| Display Field| System shall display the type of insurance coverage associated with the policy.  
4| Insurance Class| Display Field| System shall display the insurance classification of the policy.  
5| Garage Type| Display Field| System shall display the type of garage authorized under the insurance policy.  
6| Vehicle Code| Display Field| System shall display the vehicle model code associated with the insurance policy.  
7| Effective From| Display Field| System shall display the insurance coverage effective start date.  
8| Effective To| Display Field| System shall display the insurance coverage expiration date.  
  
**Business Rules**

  * Insurance information shall be displayed based on data received from integrated systems.

  * Policy information shall be displayed only when insurance records are available for the selected vehicle.

  * Effective From and Effective To shall display the insurance coverage period.

  * Blank values shall be displayed when insurance information is not available.



  11. **Save Vehicle Information Operation**


**Step**| **Operation**| **System Behaviour**  
---|---|---  
1| User updates editable Vehicle Information fields.| System shall mark the pop-up as having unsaved changes.  
2| User clicks Save Vehicle Information.| System shall perform frontend validation for mandatory fields and configured field rules.  
3| Validation fails.| System shall display the applicable validation message and shall not submit the save request.  
4| Validation succeeds.| System shall submit the updated editable vehicle information to NEW CRM.  
5| Save succeeds.| System shall display the success message, refresh the Vehicle Information data, and clear the unsaved changes state.  
6| Save fails.| System shall display the applicable error message and allow the user to retry.  
  
  12. **System and Warning Messages**


**Sl. No.**| **Scenario**| **Message / Behaviour**  
---|---|---  
1| License Plate is blank when saving| System shall display: License Plate is required.  
2| Province is not selected when saving| System shall display: Province is required.  
3| No editable data is changed before saving| System shall display: No Changes to Save.  
4| User closes the pop-up with unsaved changes| System shall ask for confirmation before discarding unsaved changes.  
5| Vehicle information update succeeds| System shall display a success message and refresh the vehicle information.  
6| Vehicle information update fails| System shall display an error message and allow the user to retry.  
7| Section data is not available| System shall display blank values for the unavailable section fields.  
  
## ⬆️ Pre-Submit Validations (Frontend Check)

  * **Format Checking:** The Vehicle Detail pop-up contains display and editable both fields.

  * **Mandatory Selection Validation:** The pop-up is opened for the selected vehicle from Customer View and allowed to open, edit, and view the screen.




##  Post-Submit Validations (Business Validations) 

  * **User Permission / Access Validation:** Access to the Vehicle Detail pop-up shall follow role-based access control rules defined in NEW CRM. Only authorized users shall be allowed to open, edit, and view the screen.

  * **Referential Integrity Checks:** The system shall retrieve and display information for the currently selected vehicle from the Customer View screen; if the related customer, vehicle, or insurance data cannot be retrieved, the system shall stop the load and show the applicable screen-specific error from Validation Rules.

  * **Operation Flow Check:** The Vehicle Detail pop-up shall open only from the **View Vehicle Detail** icon for the selected vehicle.

  * **Business Rule Validation:** If the vehicle is not enrolled in a service or membership program, the corresponding participation status shall indicate non-participation. Membership information shall be displayed only when enrolment information is available.




##  On Successful Operations (Screen Behavior)

  * **Screen Mode Transition:** The Vehicle Detail pop-up contains display and editable both fields **Initial Mode**. Expanding or collapsing sections shall not change the screen mode. Selecting **Close** shall return the user to the Customer View screen.

  * **Data Refresh / Search Result Refresh:** On successful popup initialization, the system shall retrieve and display data for the selected vehicle.

  * **Field Enable/Disable State:** All detail fields in the Vehicle Information, and Insurance Information sections shall remain display-only after successful load.

  * **Button State Change:** The **Expand All / Hide All** control and each **Hide/Expand Section Arrow** shall remain available to let the user expand or collapse content. The **Close** button shall remain enabled.

  * **Redirect / Navigation:** After reviewing the data, the user may close the pop-up and return to the Customer View screen.




##  On Error Operations (Screen Behavior) 

  * **Screen Mode Retention:** When an error occurs during popup initialization, The Vehicle Detail pop-up contains display and editable both fields.

  * **Error Message Reference:** The system shall use the message IDs defined in Validation Rules for on-load failures.

  * **Rollback Behavior:** No data update or submit transaction is performed from this popup; therefore no rollback operation is applicable. When a retrieval error occurs, the system shall stop loading the affected popup content.




##  Exit Operation

The Close action shall close the Vehicle Detail pop-up and return the user to the Customer screen.

**No.**| **Requirement**  
---|---  
1| When the user clicks `Close`, the system shall close the Vehicle Detail pop-up.  
2| After the pop-up is closed, the user shall be returned to the Customer screen.  
  
##  Other Screen-Specific Operations

### Expand All / Hide All Operation

The `Expand All / Hide All` icon shall allow users to expand or collapse all sections on the Vehicle Detail pop-up simultaneously.

**No.**| **Requirement**  
---|---  
1| The system shall provide an `Expand All / Hide All` icon on the Vehicle Detail pop-up.  
2| When the user triggers `Expand All`, the system shall expand all available sections on the screen.  
3| When the user triggers `Hide All`, the system shall collapse all available sections on the screen.

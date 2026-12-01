# [WCRM010301] TMT Activity Maintenance - PM

**Field**| **Value**  
---|---  
**Function Name**|  TMT Activity Master Maintenance - PM  
Document Status| PM1-1036d56a7c-fc65-3da0-a04c-09e5a083210eSystem Jira  
Created By| Shivam Varshney  
Created Date| 29/6/2026  
Legacy Function ID| NA  
  
##  Revision History

**S. No.**| **Version No.**| **Revised For**| **Updated By**| **Updated Date**| **Reviewed By**| **Reviewed Date**  
---|---|---|---|---|---|---  
1| v.10| Initial DRD for client review| Shivam Varshney| 29/6/2026|  | Jul 1, 2026  
2| v.11| Feedback points| Shivam Varshney| 01/07/2026|  |   
  
#  Objective

The objective of this screen is to allow TMT users to configure **Periodic Maintenance (TMT)** activity setup by maintaining Service/Repair Inspection Items, mandatory item settings, Contact Process, Communication Channel, and Activity Day definitions for the selected Activity Type. The maintained configuration will be used as the master setup during call plan generation and customer follow-up activities.

##  Pre-condition

  * User must be logged into the CRM system with valid credentials and TMT role access.

  * Required master data must be available for Activity Type, Repair/Service Code, Contact Process, and Channel.




##  Post-condition

  * Upon successful Save, the system stores the Service & Repair Inspection Item configuration, including Item, Mandatory, Contact Process, Channel, and Activity Day details.

  * Saved configuration becomes available for activity generation and customer follow-up processing.

  * Mandatory flag configuration is saved and used to identify Repair/Inspection Code Items that Dealer must include in activity.

  * Deleted Item records are no longer displayed after successful Save and should not be available to the Dealer (DLR).

  * Dealer should be able to see and configured the added item from TMT.




#  Display Order

**Section**| **No.**| **Field Name**| **Order (ASC / DESC)**  
---|---|---|---  
Service & Repair Inspection| 1| Repair/Inspection Code| ASC  
Contact Channel Details| 2| Activity Day & Channel | ASC  
  
#  Access Control

**Role**| **Screen Access**  
---|---  
TMT| Y  
DLR - Admin| Y  
DLR - User (Staff)| Y  
DLR-Manager| Y  
  
**Note:** Screen is accessible as per the role assignment through  TopServ **Role Master** page for creating roles and an **Assign Screen to Role** page for mapping roles to screens. Therefore, any user assigned to a role that has permission to access this screen will be able to access it. TMT users access this screen as TMT/HO only

#  Button Settings

##  Screen Mode

**Screen Mode No.**| **Screen Mode**| **Section No.**| **Section**| **Description**  
---|---|---|---|---  
  
  1. 
|  Initial Mode| a| Activity Type| System loads the screen with Periodic Maintenance as the selected Activity Type. On selection of Periodic Maintenance Item Radio button, Periodic Maintenance Item section data will be displayed.  
  
  1. 
| Initial Mode| b| Service and Repair Inspection Item| Service and Repair Inspection Item grid is displayed. **Repair/Inspection Code** **Items** dropdowns, **Mandatory** checkboxes, Add Row, and Delete Row actions are disabled. Row Number and Status columns are displayed in read-only mode.  
  
  1. 
| Initial Mode| c| Contact Channel Details| Contact Channel Details grid is displayed. Contact Process and Channel dropdowns, Activity Day field, Add Button and Delete Icon actions are enabled. Row Number and Status columns are displayed in read-only mode.  
  
  1. 
| Initial Mode| d| Action Button Section| Save button and Set template will be displayed and enabled  
  
  2. 
| Add Mode| a| Activity Type| Activity Type options are displayed and enabled for selection.  
  
  2. 
| Add Mode| b| Service and Repair Inspection Item| Service and Repair Inspection Item grid is displayed. Item dropdowns and Mandatory checkboxes are enabled. Add Row and Delete Row actions are available and enabled. Row Number and Status columns are displayed in read-only mode.  
  
  2. 
| Add Mode| c| Contact Channel Details| Contact Channel Details grid is displayed. Contact Process and Channel dropdowns are enabled for selection. Activity Day field is enabled. Add Button and Delete Icon actions are available. Row Number and Status columns are displayed in read-only mode.  
  
  2. 
| Add Mode| d| Action Button Section| Save button and Set template will be displayed and enabled  
  
**Button State: E = Enable, - = Not Available, D = disable**

Mode/Section| **Add**| **Save**| **Delete**| **Set Template**  
---|---|---|---|---  
1.c| E| -| E| -  
1.d| -| E| -| E  
2.c| E| -| E| -  
2.d| -| E| -| E  
  
#  Menu Path

**No.**| **Menu Path**  
---|---  
1| TASC application list page -> CRM Application -> Activity Setup-> TMT Activity Maintenance  
  
#  Screen Flow

After logging in, the user navigates to Activity Setup, then to TMT Activity Maintenance.

The user clicks Activity Setup in the left navigation menu and selects TMT Activity Maintenance. The system redirects the user to the Setup Activity: Periodic Maintenance (TMT) screen.

#  UX Design

# Link: [https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=801-31910&t=1ZaLM4ugqW7S0Syo-1](https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=801-31910&t=1ZaLM4ugqW7S0Syo-1)

#  Item Description 

Please refer sheet **Item_Desc** as attached. 

#  Screen API Details

Please refer sheet **API Details**.

# Data Map

Please refer sheet **Data_Map**.

#  Validation Rules (Logging Message)

## **Common Messages (Errors, Warnings, and Information)**

S. No.| Event| Cause| Type| Message ID| Display Message| Action  
---|---|---|---|---|---|---  
1| ON_Load| User attempts navigation with unsaved changes.| Warning| WRN0004| Changes have been made. Do you wish to proceed?| User may continue navigation or remain on screen.  
2| ON_Load| Unable to retrieve data during page load.| Error| ERR0035| Unable to retrieve data during page load.| Display the error message and prevent page loading until data retrieval is successful.  
3| Save| Item value is not selected for one or more Service and repair Inspection Item rows.| Error| ERR0001| {field} is required.| Click OK, select Service and repair Inspection Item for all applicable rows, and try again.  
4| Save| Same Service and repair Inspection Item exists in multiple rows.| Error| ERR0005| Duplicate record exists.| Click OK, remove the duplicate Service and Repair Inspection Item, and try again.  
5| Action (Delete Icon)| User clicks Delete icon for Service and repair Inspection Item or Contact Channel Details row.| Warning| WRN0002| Are you sure to delete data?| Click OK to mark the row for deletion or Cancel to retain the record.  
6| Save| User clicks Save without changes to the configuration.| Warning| WRN0001| No changes to save.| Click OK to remain on the current screen.  
7| Save| Setup configuration saved successfully.| Info| INF0001| Record saved successfully.| No action required.  
8| Save| Template is not selected for Email/SMS/Line OA.| Error| ERR0024| Template is required for {channel}.| Click Set Template to set template for that communication channel.  
9| Save| User clicks Save button.| Warning| WRN0003| Do you wish to save changes?| Show save confirmation popup before processing.  
10| Save/ Tab-out Contact Process| Contact Process is blank.| Error| ERR0001| {field} is required.| Select Contact Process and try again.  
11| Save/ Tab-out Channel| Channel is blank.| Error| ERR0001| {field} is required.| Select Channel and try again.  
12| Save/ Tab-out Activity Day| Activity Day is blank.| Error| ERR0001| {field} is required.| Enter Activity Day and try again.  
13| Save| Duplicate Contact Process and Channel combination exists.| Error| ERR0005| Duplicate record exists.| Remove duplicate Contact Process + Channel combination.  
14| Save/ Tab-out Activity Day| Non-numeric value entered.| Error| ERR0006| Invalid numeric value.| Enter numeric value only.  
15| Save/ Tab-out Activity Day| Activity Day outside allowed range.| Error| ERR0020| {field} must be between {min} and {max}.| Enter valid Activity Day value.  
16| Save/ Tab-out Activity Day| Activity Day exceeds allowed length.| Error| ERR0002| {field} must not exceed {max} characters.| Enter defined length of Activity Day  
17| Save| System exception occurred while retrieving screen data, database connection failure, API service unavailable, or unexpected server-side error.| Error| ERR0036| An unexpected error occurred, please contact administrator.| Stop screen loading process and advise user to contact administrator if the problem persists.  
18| Save| The selected Repair/Inspection record is currently being used in one or more Dealer Activity Setup records. Records that are in use cannot be deleted.| Error| ERR0039| Repair/Inspection Code is currently in use and cannot be deleted.| Do not delete the Repair/Inspection record. Display the error message and remain on the TMT Activity Maintenance screen.  
  
### Common Error - Screens

## Screen Specific Errors

**S. No.**| **Event**| **Cause**| **Type**| **Message Id**| **Log Message**| **Action**  
---|---|---|---|---|---|---  
1| ON_Load| Multiple activity configurations found for the specified Activity Type in TMT.| Error| ERR0037| Multiple activity records found for specified Activity Type in TMT.| Review the activity configuration and ensure only one activity record exists for the selected criteria.  
2| ON_Load| No activity configuration exists for the specified Activity Type in TMT.| Error| ERRD0030138| No activity configured yet for specified Activity Type in TMT.| Configure the activity setup for the selected criteria before proceeding.  
3| Save/Update| Activity Day is outside the allowed range for Contact Process "Service Follow-up".| Error| ERR0039| Invalid Activity Day.| Enter an Activity Day value between -30 and 30 and try again.  
4| Save/Update| No active Repair/Inspection item exists in the Service & Repair Inspection grid.| Error| ERR0041| Repair/Inspection code is required.| Add at least one Repair/Inspection item before saving.  
  
#  Operation Description

This section describes confirmed operations for the Setup Activity - Periodic Maintenance (TMT) screen based on the uploaded template details.

##  On-Load Operation

### Default Data - Header and Detail Section

  * System loads **Setup Activity by TMT - Periodic Maintenance** screen.

  * Existing **Service & Repair Inspection Items** and **Contact Channel Details** are displayed.

  * **The valid TMT contact channels are Email, and SMS. Other contact channels (LINE and T-Connect) will be managed in the CareCenter system to send out the notification**

  * Repair/Inspection Code will be populated from PM Operation Master Table. 

  * Inspection Code and Description will be disabled for existing Service and Repair Inspection Items record.

  * Activity Type **Periodic Maintenance** is selected by default.

  * Deleted records should not be displayed to the user as it is removed from table.




### Enable / Disable - All Controls

  * Add, Delete, and Save actions are enabled based on user permissions.

  * Inspection Code, Contact Process, Channel, and Activity Day fields are enabled.

  * Description field is read-only.




### Common On-Load Details

  * System loads Repair/ Inspection code, Contact Processes, and Channels from master data.

  * Contact process dropdown should be populated as: **Service Follow-up.**

  * Deleted records will not be visible in the Inspection and Contact Process sections; only active records will be displayed.




###  Validations (Frontend Check)

  * **Activity name:** The Activity Name must not be empty and must follow maximum length constraints.

  * **Inspection selection:** At least one inspection item must be selected.

  * **Channel:** Channel selection is mandatory for each row.

  * **Service Follow-up : **Activity Day is an editable textbox on selection of "Service Follow-up" Contact Process that allows users to enter a value between -30 and 30. The field is blank by default.

  * **Activity day:** Activity Day must be a mandatory and should have valid numeric value max digit 2 and**** Range -30<X<30 in days.

  * **Save behavior:** If any validation fails, the system must block the save action and display appropriate error messages near the respective fields.




###  Submit Validations (Business Validations)

  * At least one **Contact Process** record must be configured.

  * **Contact Process** is mandatory for each row.

  * **Channel** is mandatory for each row.

  * **Activity Day** is mandatory and cannot be blank.

  * Duplicate **Contact Process + Channel** combinations are not allowed.

  * **Activity Day** must contain numeric values only.

  * **Activity Day** must be within the configured minimum and maximum range defined in the backend.

  * System should display appropriate validation messages when any validation rule fails.

  * Records with validation errors should not be saved until all errors are resolved.




###  On Successful Operations (Screen behavior)

  * **Successful Save:** On successful save, the system returns an HTTP 201 (Created) response containing the status, and success message.

  * **Success Message:** System displays "**Record Saved Successfully** "




##  Add Operation

Add operation is used to create the Periodic Maintenance activity setup in Add mode.

  * **Activity Type:** Periodic Maintenance is selected for activity setup.

  * The newly added row should be marked with **Status = ADD**.

  * The **Repair/Inspection Code** field should be populated from Operation code master and selectable.

  * Upon selection of a **Repair/Inspection Code** , the corresponding **Description** should be automatically populated by the system.

  * Appropriate validation rules should be applied before the record is saved.




##  **Update Record**

  * Existing records can be modified by the user.

  * When an existing Repair/Inspection Code Item is updated with Mandatory Flag as Checked, the **Status** should be changed to **UPD**.

  * User can check and uncheck mandatory column.

  * Description is auto populated based on the selected Inspection Code and disabled. 




##  Delete Operation

Delete operation is applicable for row-level deletion in Service & Repair Inspection and Contact Channel Details.

  * Clicking the Delete icon marks the selected record with Status = DEL.

  * Upon successful save, the record will be deleted in the database.




**Note: Users shall not be allowed to delete a Mileage record if any dealer has already configured an activity for that Mileage.**

##  Save Operation

  * **System should:**

    * Validate all mandatory fields and ensure that required information is entered before processing.

    * Validate duplicate entries and prevent saving records with duplicate configurations.

    * Process records based on the selected **Status** :

      * **ADD** -> Insert a new record into the system.

      * **UPD** -> Update the existing record with the latest information.

      * **DEL** -> Mark the status as DEL and on click of Save, Delete the selected record from the Backend table.

    * Save all configured **Service & Repair Item** details along with their mandatory.

    * Save all configured **Contact Channel** details and associated process information.

    * Display appropriate validation messages if any errors occur during processing.

    * Display a success message upon successful completion of the save operation.




## Set Template Operation

When the user clicks **Save** , the system validates whether communication templates are configured for all selected contact channels.

If a contact channel is selected but its corresponding template has not been configured, the activity cannot be saved.

**SMS Template**

**Fields**

  * Message




**Validation**

  * Message is mandatory if SMS channel is configured.

  * Character counter shall be displayed.

  * Maximum length:

    * ~~Thai: 70 characters~~

    * ~~English: 160 characters~~

    * Thai : Maximum 70 characters per SMS(due to Unicode encoding).

    * English: Maximum 160 characters per SMS.

  * System shall prevent users from exceeding the configured limit.




**Preview**

  * Clicking **Preview** shall display the SMS content in a popup window.

  * System variables shall be replaced with sample values for preview purposes.




* * *

**Email Template**

**Fields**

  * Subject

  * Message




**Validation**

  * Subject is mandatory.

  * Message is mandatory.

  * Email template is required when Email channel is selected.




**Preview**

  * User can preview the email content before saving.

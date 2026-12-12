param(
    [int]$Port = 3090,
    [string]$DataDir = ""
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PublicDir = Join-Path $RootDir "public"
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $DataDir = Join-Path $RootDir "data"
}
$DbPath = Join-Path $DataDir "db.json"
$PrivateIdDir = Join-Path $DataDir "private_ids"

if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
if (-not (Test-Path $PrivateIdDir)) { New-Item -ItemType Directory -Path $PrivateIdDir -Force | Out-Null }

# In-memory auth sessions: token -> @{ role; username; name; expiresAt }
$Script:Sessions = @{}

$Script:DefaultUsers = @(
    @{ username = "admin"; password = "admin123"; role = "admin"; name = "Campus Administrator" },
    @{ username = "staff"; password = "staff123"; role = "staff"; name = "Entry Gate Staff" }
)

function Get-Sha256Hex([string]$inputStr) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($inputStr)
    $hash = $sha.ComputeHash($bytes)
    $sha.Dispose()
    return ($hash | ForEach-Object { $_.ToString("x2") }) -join ""
}

function Find-ValidUser($db, [string]$username, [string]$password) {
    $envAdminUser = if ($env:ADMIN_USERNAME) { $env:ADMIN_USERNAME } else { "" }
    $envAdminPass = if ($env:ADMIN_PASSWORD) { $env:ADMIN_PASSWORD } else { "" }
    $envStaffUser = if ($env:STAFF_USERNAME) { $env:STAFF_USERNAME } else { "" }
    $envStaffPass = if ($env:STAFF_PASSWORD) { $env:STAFF_PASSWORD } else { "" }

    if ($envAdminUser -and $envAdminPass -and $username -eq $envAdminUser -and $password -eq $envAdminPass) {
        return @{ username = $envAdminUser; role = "admin"; name = "Campus Administrator" }
    }
    if ($envStaffUser -and $envStaffPass -and $username -eq $envStaffUser -and $password -eq $envStaffPass) {
        return @{ username = $envStaffUser; role = "staff"; name = "Entry Gate Staff" }
    }

    if ($null -ne $db.users) {
        $inHash = Get-Sha256Hex $password
        foreach ($u in @($db.users)) {
            if ($u.username -eq $username -and $u.passwordHash -eq $inHash) {
                return @{ username = $u.username; role = $u.role; name = $u.name }
            }
        }
        # If admin/staff was overridden in DB, do not fall back to default password for that role
        $overriddenRoles = @($db.users | ForEach-Object { $_.role })
        foreach ($du in $Script:DefaultUsers) {
            if ($overriddenRoles -contains $du.role) { continue }
            if ($du.username -eq $username -and $du.password -eq $password) {
                return $du
            }
        }
        return $null
    }

    return ($Script:DefaultUsers | Where-Object { $_.username -eq $username -and $_.password -eq $password } | Select-Object -First 1)
}

$Script:AllowedSchoolIdTypes = @(
    "Current School Identity Card",
    "School-Issued Student ID",
    "School Enrollment / Identity Document"
)

$Script:DisallowedIdKeywords = @(
    "aadhaar", "aadhar", "uidai", "pan card", "passport", "driving license",
    "driver license", "voter id", "epic", "ration card", "govt id", "government id",
    "national id", "ssn"
)

function Get-DefaultSettings {
    return @{
        campusName                      = "HAL IISc Challakere Campus"
        generalFreeQuotaPerDay          = 100
        generalPriceAfterQuota          = 10
        schoolStudentPrice              = 0
        schoolIdRequired                = $true
        schoolStudentVerificationRequired = $true
        maxPhysicalCapacityPerDay       = 300
        maxSchoolGroupSize              = 60
        teacherPricingMode              = "normal"      # normal | exempt_free | custom_rate
        teacherCustomPrice              = 10
        schoolGroupApprovalMode         = "auto_within_capacity" # auto_within_capacity | admin_approval_required
        allowSchoolGroupExtraCapacity   = $false
        schoolGroupExtraCapacityLimit   = 50
        allowGroupCsvUpload             = $true
        studentIdRetentionDays          = 30
        currencySymbol                  = "₹"
    }
}

function New-SeedDatabase {
    $today = (Get-Date).ToString("yyyy-MM-dd")
    $tomorrow = (Get-Date).AddDays(1).ToString("yyyy-MM-dd")
    $dayAfter = (Get-Date).AddDays(2).ToString("yyyy-MM-dd")

    $settings = Get-DefaultSettings

    # Seed bookings so key scenarios are immediately demonstrable:
    # 1. Today: 98 general visitors confirmed (remaining free quota = 2, remaining physical = 202)
    # 2. Tomorrow: 100 general visitors confirmed + 1 school group with pending & correction-requested students
    # 3. Day+2: 298 total visitors confirmed (remaining physical = 2 out of 300!)
    $bookings = @(
        @{
            bookingId              = "BK-2026-1001"
            qrToken                = "QR-GRP-1001-ALPHA"
            bookingType            = "INDIVIDUAL"
            visitorCategory        = "General Visitor"
            visitDate              = $today
            timeSlot               = "10:00 AM - 12:00 PM"
            contactName            = "Ananya Deshmukh"
            contactMobile          = "9876543210"
            contactEmail           = "ananya.d@example.com"
            generalCount           = 98
            collegeCount           = 0
            otherCount             = 0
            schoolStudentCount     = 0
            teacherAdultCount      = 0
            schoolDetails          = $null
            students               = @()
            status                 = "CONFIRMED"
            approvalStatus         = "APPROVED"
            specialCapacityApproved = $false
            extraSpacesApproved    = 0
            checkInStatus          = "NOT_CHECKED_IN"
            checkedInAt            = $null
            checkedOutAt           = $null
            pricing                = @{
                generalFreeCount    = 98
                generalPaidCount    = 0
                generalAmount       = 0
                teacherAmount       = 0
                schoolStudentFreeCount = 0
                schoolStudentAmount = 0
                totalAmount         = 0
            }
            createdAt              = (Get-Date).AddHours(-5).ToString("o")
            updatedAt              = (Get-Date).AddHours(-5).ToString("o")
        },
        @{
            bookingId              = "BK-2026-1002"
            qrToken                = "QR-GRP-1002-HERITAGE"
            bookingType            = "INDIVIDUAL"
            visitorCategory        = "General Visitor"
            visitDate              = $tomorrow
            timeSlot               = "09:30 AM - 11:30 AM"
            contactName            = "Rohan Kulkarni"
            contactMobile          = "9822011223"
            contactEmail           = "rohan.k@example.com"
            generalCount           = 100
            collegeCount           = 0
            otherCount             = 0
            schoolStudentCount     = 0
            teacherAdultCount      = 0
            schoolDetails          = $null
            students               = @()
            status                 = "CONFIRMED"
            approvalStatus         = "APPROVED"
            specialCapacityApproved = $false
            extraSpacesApproved    = 0
            checkInStatus          = "NOT_CHECKED_IN"
            checkedInAt            = $null
            checkedOutAt           = $null
            pricing                = @{
                generalFreeCount    = 100
                generalPaidCount    = 0
                generalAmount       = 0
                teacherAmount       = 0
                schoolStudentFreeCount = 0
                schoolStudentAmount = 0
                totalAmount         = 0
            }
            createdAt              = (Get-Date).AddHours(-4).ToString("o")
            updatedAt              = (Get-Date).AddHours(-4).ToString("o")
        },
        @{
            bookingId              = "BK-2026-1003"
            qrToken                = "QR-GRP-1003-VIDYA"
            bookingType            = "SCHOOL_GROUP"
            visitorCategory        = "School Student"
            visitDate              = $tomorrow
            timeSlot               = "11:00 AM - 01:30 PM"
            contactName            = "Meera Nair"
            contactMobile          = "9845098450"
            contactEmail           = "coordinator@vidyamandir.edu.in"
            generalCount           = 0
            collegeCount           = 0
            otherCount             = 0
            schoolStudentCount     = 3
            teacherAdultCount      = 1
            schoolDetails          = @{
                schoolName      = "Vidya Mandir High School"
                schoolAddress   = "42 MG Road, Bengaluru"
                schoolLocation  = "Bengaluru"
                schoolContact   = "080-22334455"
                schoolEmail     = "office@vidyamandir.edu.in"
                teacherName     = "Meera Nair"
                teacherMobile   = "9845098450"
                purposeOfVisit  = "Science Exhibition & Astronomy Lab Tour"
            }
            students               = @(
                @{
                    studentId          = "STU-1003-1"
                    qrToken            = "QR-STU-1003-1"
                    fullName           = "Aarav Sharma"
                    dobOrAge           = "13"
                    schoolName         = "Vidya Mandir High School"
                    schoolLocation     = "Bengaluru"
                    classGrade         = "Grade 8"
                    schoolIdType       = "Current School Identity Card"
                    schoolIdRef        = "VMHS-2026-0814"
                    accompanyingAdultName   = "Meera Nair"
                    accompanyingAdultMobile = "9845098450"
                    verificationStatus = "VERIFIED"
                    correctionNote     = ""
                    proofFileName      = "aarav_school_id.png"
                    proofStoredPath    = ""
                    idPurged           = $false
                    checkInStatus      = "NOT_CHECKED_IN"
                },
                @{
                    studentId          = "STU-1003-2"
                    qrToken            = "QR-STU-1003-2"
                    fullName           = "Diya Patel"
                    dobOrAge           = "14"
                    schoolName         = "Vidya Mandir High School"
                    schoolLocation     = "Bengaluru"
                    classGrade         = "Grade 9"
                    schoolIdType       = "School-Issued Student ID"
                    schoolIdRef        = "VMHS-2026-0922"
                    accompanyingAdultName   = "Meera Nair"
                    accompanyingAdultMobile = "9845098450"
                    verificationStatus = "PENDING VERIFICATION"
                    correctionNote     = ""
                    proofFileName      = "diya_id_card.pdf"
                    proofStoredPath    = ""
                    idPurged           = $false
                    checkInStatus      = "NOT_CHECKED_IN"
                },
                @{
                    studentId          = "STU-1003-3"
                    qrToken            = "QR-STU-1003-3"
                    fullName           = "Kabir Verma"
                    dobOrAge           = "13"
                    schoolName         = "Vidya Mandir High School"
                    schoolLocation     = "Bengaluru"
                    classGrade         = "Grade 8"
                    schoolIdType       = "School Enrollment / Identity Document"
                    schoolIdRef        = "VMHS-TEMP-11"
                    accompanyingAdultName   = "Meera Nair"
                    accompanyingAdultMobile = "9845098450"
                    verificationStatus = "REJECTED"
                    correctionNote     = "Uploaded document was unclear and missing school stamp. Please upload valid school ID."
                    proofFileName      = ""
                    proofStoredPath    = ""
                    idPurged           = $false
                    checkInStatus      = "NOT_CHECKED_IN"
                }
            )
            status                 = "CONFIRMED"
            approvalStatus         = "APPROVED"
            specialCapacityApproved = $false
            extraSpacesApproved    = 0
            checkInStatus          = "NOT_CHECKED_IN"
            checkedInAt            = $null
            checkedOutAt           = $null
            pricing                = @{
                generalFreeCount    = 0
                generalPaidCount    = 1
                generalAmount       = 10
                teacherAmount       = 10
                schoolStudentFreeCount = 1
                schoolStudentAmount = 0
                totalAmount         = 10
            }
            createdAt              = (Get-Date).AddHours(-3).ToString("o")
            updatedAt              = (Get-Date).AddHours(-2).ToString("o")
        },
        @{
            bookingId              = "BK-2026-1004"
            qrToken                = "QR-GRP-1004-CAP298"
            bookingType            = "INDIVIDUAL"
            visitorCategory        = "General Visitor"
            visitDate              = $dayAfter
            timeSlot               = "09:30 AM - 11:30 AM"
            contactName            = "City Civic Tour Batch"
            contactMobile          = "9900112233"
            contactEmail           = "tours@civic.org"
            generalCount           = 298
            collegeCount           = 0
            otherCount             = 0
            schoolStudentCount     = 0
            teacherAdultCount      = 0
            schoolDetails          = $null
            students               = @()
            status                 = "CONFIRMED"
            approvalStatus         = "APPROVED"
            specialCapacityApproved = $false
            extraSpacesApproved    = 0
            checkInStatus          = "NOT_CHECKED_IN"
            checkedInAt            = $null
            checkedOutAt           = $null
            pricing                = @{
                generalFreeCount    = 100
                generalPaidCount    = 198
                generalAmount       = 1980
                teacherAmount       = 0
                schoolStudentFreeCount = 0
                schoolStudentAmount = 0
                totalAmount         = 1980
            }
            createdAt              = (Get-Date).AddHours(-1).ToString("o")
            updatedAt              = (Get-Date).AddHours(-1).ToString("o")
        }
    )

    return @{
        settings  = $settings
        bookings  = $bookings
        auditLogs = @(
            @{
                timestamp = (Get-Date).ToString("o")
                actor     = "system"
                action    = "SEED_INITIALIZED"
                details   = "Initialized campus visitor booking system with configurable rules."
            }
        )
    }
}

function Load-Db {
    if (-not (Test-Path $DbPath)) {
        $seed = New-SeedDatabase
        Save-Db $seed
        return $seed
    }
    $raw = Get-Content -Path $DbPath -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($raw)) {
        $seed = New-SeedDatabase
        Save-Db $seed
        return $seed
    }
    $db = $raw | ConvertFrom-Json
    if ($null -eq $db.bookings) { $db | Add-Member -NotePropertyName bookings -NotePropertyValue @() -Force }
    if ($null -eq $db.auditLogs) { $db | Add-Member -NotePropertyName auditLogs -NotePropertyValue @() -Force }
    # Normalize bookings & students to arrays
    $db.bookings = @($db.bookings)
    foreach ($b in $db.bookings) {
        if ($null -eq $b.students) { $b | Add-Member -NotePropertyName students -NotePropertyValue @() -Force }
        else { $b.students = @($b.students) }
    }
    $db.auditLogs = @($db.auditLogs)
    return $db
}

function Save-Db($db) {
    $json = $db | ConvertTo-Json -Depth 15
    [System.IO.File]::WriteAllText($DbPath, $json, [System.Text.UTF8Encoding]::new($false))
}

function Add-AuditLog($db, [string]$actor, [string]$action, [string]$details) {
    $entry = [PSCustomObject]@{
        timestamp = (Get-Date).ToString("o")
        actor     = $actor
        action    = $action
        details   = $details
    }
    $logs = [System.Collections.ArrayList]@($db.auditLogs)
    $logs.Insert(0, $entry)
    if ($logs.Count -gt 200) {
        $logs = $logs.GetRange(0, 200)
    }
    $db.auditLogs = @($logs)
}

function Mask-Id([string]$val) {
    if ([string]::IsNullOrWhiteSpace($val)) { return "" }
    $trim = $val.Trim()
    if ($trim.Length -le 4) { return "****" }
    $last4 = $trim.Substring($trim.Length - 4)
    return ("*" * ($trim.Length - 4)) + $last4
}

function Test-IsDisallowedGovtId([string]$idType, [string]$idRef) {
    $combined = ("$idType $idRef").ToLowerInvariant()
    foreach ($kw in $Script:DisallowedIdKeywords) {
        if ($combined.Contains($kw)) {
            return $true
        }
    }
    return $false
}

function Get-BookingPeopleCount($booking) {
    $g = [int]($booking.generalCount)
    $c = [int]($booking.collegeCount)
    $o = [int]($booking.otherCount)
    $s = [int]($booking.schoolStudentCount)
    $t = [int]($booking.teacherAdultCount)
    return ($g + $c + $o + $s + $t)
}

function Get-DateStats($db, [string]$visitDate) {
    $settings = $db.settings
    $occupiedPhysical = 0
    $usedGeneralQuota = 0
    $confirmedSchoolStudents = 0
    $pendingSpecialSpaces = 0
    $approvedExtraCapacity = 0

    foreach ($b in @($db.bookings)) {
        if ($b.visitDate -ne $visitDate) { continue }
        if ($b.status -eq "CANCELLED" -or $b.status -eq "REJECTED") { continue }
        if ($b.approvalStatus -eq "PENDING_SPECIAL_CAPACITY" -or $b.approvalStatus -eq "REJECTED") {
            $pendingSpecialSpaces += (Get-BookingPeopleCount $b)
            continue
        }

        $people = Get-BookingPeopleCount $b
        $occupiedPhysical += $people
        if ($b.specialCapacityApproved -eq $true) {
            $approvedExtraCapacity += [int]$b.extraSpacesApproved
        }

        $nonSchool = [int]$b.generalCount + [int]$b.collegeCount + [int]$b.otherCount
        $teachers = [int]$b.teacherAdultCount
        if ($settings.teacherPricingMode -eq "normal") {
            $usedGeneralQuota += ($nonSchool + $teachers)
        } else {
            $usedGeneralQuota += $nonSchool
        }
        $confirmedSchoolStudents += [int]$b.schoolStudentCount
    }

    $maxCap = [int]$settings.maxPhysicalCapacityPerDay
    $effectiveCap = $maxCap + $approvedExtraCapacity
    $remainingPhysical = [Math]::Max(0, $effectiveCap - $occupiedPhysical)
    $generalFreeQuota = [int]$settings.generalFreeQuotaPerDay
    $remainingGeneralFree = [Math]::Max(0, $generalFreeQuota - $usedGeneralQuota)

    return [PSCustomObject]@{
        visitDate                = $visitDate
        maxPhysicalCapacity      = $maxCap
        effectivePhysicalCapacity = $effectiveCap
        occupiedPhysical         = $occupiedPhysical
        remainingPhysical        = $remainingPhysical
        generalFreeQuotaPerDay   = $generalFreeQuota
        usedGeneralQuota         = $usedGeneralQuota
        remainingGeneralFreeQuota = $remainingGeneralFree
        confirmedSchoolStudents  = $confirmedSchoolStudents
        pendingSpecialSpaces     = $pendingSpecialSpaces
    }
}

function Calculate-BookingQuote($db, $payload) {
    $settings = $db.settings
    $visitDate = [string]$payload.visitDate
    if ([string]::IsNullOrWhiteSpace($visitDate)) {
        $visitDate = (Get-Date).ToString("yyyy-MM-dd")
    }
    $stats = Get-DateStats $db $visitDate

    $bookingType = [string]$payload.bookingType
    if ([string]::IsNullOrWhiteSpace($bookingType)) { $bookingType = "INDIVIDUAL" }

    $generalCount = [Math]::Max(0, [int]($payload.generalCount))
    $collegeCount = [Math]::Max(0, [int]($payload.collegeCount))
    $otherCount   = [Math]::Max(0, [int]($payload.otherCount))
    $teacherCount = [Math]::Max(0, [int]($payload.teacherAdultCount))

    $students = @()
    if ($null -ne $payload.students) {
        $students = @($payload.students)
    }
    $schoolStudentCount = [Math]::Max(0, [int]($payload.schoolStudentCount))
    if ($students.Count -gt 0 -and $schoolStudentCount -eq 0) {
        $schoolStudentCount = $students.Count
    }

    # Count student verification statuses
    $verifiedStudents = 0
    $pendingStudents = 0
    $rejectedStudents = 0
    $expiredStudents = 0
    $correctionStudents = 0

    if ($students.Count -gt 0) {
        foreach ($st in $students) {
            $vs = [string]$st.verificationStatus
            if ([string]::IsNullOrWhiteSpace($vs)) {
                $vs = $(if ($settings.schoolStudentVerificationRequired) { "PENDING VERIFICATION" } else { "VERIFIED" })
            }
            switch ($vs.ToUpperInvariant()) {
                "VERIFIED" { $verifiedStudents++ }
                "REJECTED" { $rejectedStudents++ }
                "EXPIRED"  { $expiredStudents++ }
                "CORRECTION REQUESTED" { $correctionStudents++ }
                default    { $pendingStudents++ }
            }
        }
    } else {
        if ($settings.schoolStudentVerificationRequired) {
            $pendingStudents = $schoolStudentCount
        } else {
            $verifiedStudents = $schoolStudentCount
        }
    }

    $nonSchoolVisitors = $generalCount + $collegeCount + $otherCount
    $teacherMode = [string]$settings.teacherPricingMode
    $generalPoolVisitors = $nonSchoolVisitors
    if ($teacherMode -eq "normal") {
        $generalPoolVisitors += $teacherCount
    }

    $generalFreeCount = [Math]::Min($generalPoolVisitors, $stats.remainingGeneralFreeQuota)
    $generalPaidCount = [Math]::Max(0, $generalPoolVisitors - $generalFreeCount)
    $unitPrice = [int]$settings.generalPriceAfterQuota
    $generalAmount = $generalPaidCount * $unitPrice

    $teacherAmount = 0
    $teacherPricingLabel = "Normal visitor pricing"
    if ($teacherMode -eq "exempt_free") {
        $teacherAmount = 0
        $teacherPricingLabel = "School-group teacher exemption (FREE)"
    } elseif ($teacherMode -eq "custom_rate") {
        $rate = [int]$settings.teacherCustomPrice
        $teacherAmount = $teacherCount * $rate
        $teacherPricingLabel = "Configured teacher rate ($($settings.currencySymbol)$rate/person)"
    } else {
        # Already included in generalPoolVisitors
        $teacherPricingLabel = "Follows normal visitor quota/pricing"
    }

    $schoolStudentUnitPrice = [int]$settings.schoolStudentPrice
    # Only VERIFIED school students formally receive the ₹0 exemption;
    # Pending/Rejected/Expired are NEVER auto-charged ₹10 without giving coordinator opportunity to correct.
    $verifiedSchoolAmount = $verifiedStudents * $schoolStudentUnitPrice
    $totalAmount = $generalAmount + $teacherAmount + $verifiedSchoolAmount

    $totalRequestedPeople = $nonSchoolVisitors + $schoolStudentCount + $teacherCount
    $capacityExceeded = ($totalRequestedPeople -gt $stats.remainingPhysical)
    $capacityMessage = ""
    $canRequestSpecialCapacity = $false

    if ($capacityExceeded) {
        $rem = $stats.remainingPhysical
        $spaceWord = $(if ($rem -eq 1) { "space" } else { "spaces" })
        $capacityMessage = "Only $rem visitor $spaceWord remain for this date."
        if ($bookingType -eq "SCHOOL_GROUP" -and $settings.allowSchoolGroupExtraCapacity -eq $true) {
            $overflow = $totalRequestedPeople - $rem
            if ($overflow -le [int]$settings.schoolGroupExtraCapacityLimit) {
                $canRequestSpecialCapacity = $true
            }
        }
    }

    $groupSizeExceeded = $false
    $groupSizeMessage = ""
    if ($bookingType -eq "SCHOOL_GROUP" -and $schoolStudentCount -gt [int]$settings.maxSchoolGroupSize) {
        $groupSizeExceeded = $true
        $groupSizeMessage = "School group size ($schoolStudentCount) exceeds configured maximum of $($settings.maxSchoolGroupSize) students per booking."
    }

    $hasVerificationFailure = ($rejectedStudents -gt 0 -or $expiredStudents -gt 0 -or $correctionStudents -gt 0)
    $verificationNotice = ""
    if ($hasVerificationFailure) {
        $verificationNotice = "School student eligibility could not be verified. Please contact the administrator."
    }

    return [PSCustomObject]@{
        visitDate                 = $visitDate
        bookingType               = $bookingType
        totalRequestedPeople      = $totalRequestedPeople
        nonSchoolVisitors         = $nonSchoolVisitors
        generalCount              = $generalCount
        collegeCount              = $collegeCount
        otherCount                = $otherCount
        schoolStudentCount        = $schoolStudentCount
        teacherAdultCount         = $teacherCount
        verifiedStudents          = $verifiedStudents
        pendingStudents           = $pendingStudents
        rejectedStudents          = $rejectedStudents
        expiredStudents           = $expiredStudents
        correctionStudents        = $correctionStudents
        generalFreeCount          = $generalFreeCount
        generalPaidCount          = $generalPaidCount
        generalUnitPrice          = $unitPrice
        generalAmount             = $generalAmount
        teacherAmount             = $teacherAmount
        teacherPricingMode        = $teacherMode
        teacherPricingLabel       = $teacherPricingLabel
        schoolStudentUnitPrice    = $schoolStudentUnitPrice
        schoolStudentAmount       = $verifiedSchoolAmount
        totalAmount               = $totalAmount
        currencySymbol            = $settings.currencySymbol
        dateStats                 = $stats
        capacityExceeded          = $capacityExceeded
        capacityMessage           = $capacityMessage
        canRequestSpecialCapacity = $canRequestSpecialCapacity
        groupSizeExceeded         = $groupSizeExceeded
        groupSizeMessage          = $groupSizeMessage
        hasVerificationFailure    = $hasVerificationFailure
        verificationNotice        = $verificationNotice
    }
}

function Sanitize-BookingForPublic($booking, [bool]$includeMaskedStudents = $true) {
    $studentsOut = @()
    if ($includeMaskedStudents) {
        foreach ($st in @($booking.students)) {
            $studentsOut += [PSCustomObject]@{
                studentId               = $st.studentId
                qrToken                 = $st.qrToken
                fullName                = $st.fullName
                classGrade              = $st.classGrade
                schoolName              = $st.schoolName
                schoolLocation          = $st.schoolLocation
                schoolIdType            = $st.schoolIdType
                schoolIdMasked          = $(if ($st.idPurged) { "[PURGED]" } else { Mask-Id $st.schoolIdRef })
                accompanyingAdultName   = $st.accompanyingAdultName
                verificationStatus      = $st.verificationStatus
                correctionNote          = $st.correctionNote
                idPurged                = [bool]$st.idPurged
                checkInStatus           = $st.checkInStatus
            }
        }
    }

    return [PSCustomObject]@{
        bookingId               = $booking.bookingId
        qrToken                 = $booking.qrToken
        bookingType             = $booking.bookingType
        visitorCategory         = $booking.visitorCategory
        visitDate               = $booking.visitDate
        timeSlot                = $booking.timeSlot
        contactName             = $booking.contactName
        generalCount            = [int]$booking.generalCount
        collegeCount            = [int]$booking.collegeCount
        otherCount              = [int]$booking.otherCount
        schoolStudentCount      = [int]$booking.schoolStudentCount
        teacherAdultCount       = [int]$booking.teacherAdultCount
        schoolDetails           = $booking.schoolDetails
        students                = @($studentsOut)
        status                  = $booking.status
        approvalStatus          = $booking.approvalStatus
        specialCapacityApproved = [bool]$booking.specialCapacityApproved
        extraSpacesApproved     = [int]$booking.extraSpacesApproved
        checkInStatus           = $booking.checkInStatus
        checkedInAt             = $booking.checkedInAt
        checkedOutAt            = $booking.checkedOutAt
        pricing                 = $booking.pricing
        createdAt               = $booking.createdAt
        updatedAt               = $booking.updatedAt
    }
}

function Get-GroupVerificationSummary($booking) {
    $total = @($booking.students).Count
    if ($total -eq 0) {
        if ([int]$booking.schoolStudentCount -eq 0) { return "NOT_APPLICABLE" }
        return "PENDING VERIFICATION"
    }
    $verified = @($booking.students | Where-Object { $_.verificationStatus -eq "VERIFIED" }).Count
    $rejected = @($booking.students | Where-Object { $_.verificationStatus -eq "REJECTED" -or $_.verificationStatus -eq "EXPIRED" -or $_.verificationStatus -eq "CORRECTION REQUESTED" }).Count
    $pending  = @($booking.students | Where-Object { $_.verificationStatus -eq "PENDING VERIFICATION" }).Count

    if ($verified -eq $total) { return "ALL VERIFIED ($verified/$total)" }
    if ($rejected -gt 0) { return "ACTION REQUIRED ($verified Verified, $rejected Unverified/Rejected, $pending Pending)" }
    return "PENDING VERIFICATION ($verified/$total Verified)"
}

function Read-RequestBody($request) {
    $reader = [System.IO.StreamReader]::new($request.InputStream, [System.Text.Encoding]::UTF8)
    $text = $reader.ReadToEnd()
    $reader.Close()
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    return ($text | ConvertFrom-Json)
}

function Send-JsonResponse($response, [int]$statusCode, $data) {
    $response.StatusCode = $statusCode
    $response.ContentType = "application/json; charset=utf-8"
    $response.Headers.Add("Cache-Control", "no-store")
    $json = $data | ConvertTo-Json -Depth 15
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $response.ContentLength64 = $bytes.Length
    $response.OutputStream.Write($bytes, 0, $bytes.Length)
    $response.OutputStream.Close()
}

function Send-FileResponse($response, [string]$filePath, [string]$contentType) {
    $bytes = [System.IO.File]::ReadAllBytes($filePath)
    $response.StatusCode = 200
    $response.ContentType = $contentType
    $response.ContentLength64 = $bytes.Length
    $response.OutputStream.Write($bytes, 0, $bytes.Length)
    $response.OutputStream.Close()
}

function Get-MimeType([string]$ext) {
    switch ($ext.ToLowerInvariant()) {
        ".html" { return "text/html; charset=utf-8" }
        ".css"  { return "text/css; charset=utf-8" }
        ".js"   { return "application/javascript; charset=utf-8" }
        ".json" { return "application/json; charset=utf-8" }
        ".svg"  { return "image/svg+xml" }
        ".png"  { return "image/png" }
        ".jpg"  { return "image/jpeg" }
        ".jpeg" { return "image/jpeg" }
        ".pdf"  { return "application/pdf" }
        default { return "application/octet-stream" }
    }
}

function Get-AuthSession($request) {
    $token = $request.Headers["X-Auth-Token"]
    if ([string]::IsNullOrWhiteSpace($token)) {
        $auth = $request.Headers["Authorization"]
        if ($auth -and $auth.StartsWith("Bearer ")) {
            $token = $auth.Substring(7).Trim()
        }
    }
    if ([string]::IsNullOrWhiteSpace($token)) { return $null }
    if ($Script:Sessions.ContainsKey($token)) {
        $sess = $Script:Sessions[$token]
        if ((Get-Date) -lt $sess.expiresAt) {
            return $sess
        }
        $Script:Sessions.Remove($token)
    }
    return $null
}

function Save-ProofFile([string]$bookingId, [string]$studentId, [string]$fileName, [string]$base64Data) {
    if ([string]::IsNullOrWhiteSpace($base64Data)) { return "" }
    $cleanB64 = $base64Data
    if ($cleanB64 -match "^data:[^;]+;base64,(.+)$") {
        $cleanB64 = $Matches[1]
    }
    $ext = ".bin"
    if ($fileName -match "\.(png|jpg|jpeg|pdf|webp)$") {
        $ext = "." + $Matches[1].ToLowerInvariant()
    }
    $safeName = "${bookingId}_${studentId}${ext}"
    $targetPath = Join-Path $PrivateIdDir $safeName
    $bytes = [System.Convert]::FromBase64String($cleanB64)
    if ($bytes.Length -gt 5MB) {
        throw "ID proof file exceeds 5 MB limit."
    }
    [System.IO.File]::WriteAllBytes($targetPath, $bytes)
    return $safeName
}

function Recalculate-BookingPricing($db, $booking) {
    $payload = @{
        visitDate         = $booking.visitDate
        bookingType       = $booking.bookingType
        generalCount      = [int]$booking.generalCount
        collegeCount      = [int]$booking.collegeCount
        otherCount        = [int]$booking.otherCount
        schoolStudentCount = [int]$booking.schoolStudentCount
        teacherAdultCount = [int]$booking.teacherAdultCount
        students          = @($booking.students)
    }
    # Temporarily exclude this booking from stats so we don't double-count its own quota
    $origStatus = $booking.status
    $booking.status = "CANCELLED"
    $quote = Calculate-BookingQuote $db $payload
    $booking.status = $origStatus
    $booking.pricing = @{
        generalFreeCount       = $quote.generalFreeCount
        generalPaidCount       = $quote.generalPaidCount
        generalAmount          = $quote.generalAmount
        teacherAmount          = $quote.teacherAmount
        schoolStudentFreeCount = $quote.verifiedStudents
        schoolStudentAmount    = $quote.schoolStudentAmount
        totalAmount            = $quote.totalAmount
    }
}

# Ensure DB exists at startup
$null = Load-Db

$listener = [System.Net.HttpListener]::new()
$prefix = "http://localhost:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host "=========================================================="
Write-Host " Campus Visitor Booking & School Free-Entry Server"
Write-Host " Listening on $prefix"
Write-Host " Data Store: $DbPath"
Write-Host " Press Ctrl+C to stop."
Write-Host "=========================================================="

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $req = $context.Request
        $res = $context.Response

        try {
            $method = $req.HttpMethod.ToUpperInvariant()
            $rawPath = $req.Url.AbsolutePath
            $path = $rawPath.TrimEnd('/')
            if ([string]::IsNullOrEmpty($path)) { $path = "/" }

            # --- API ROUTES ---
            if ($path -eq "/api/health" -and $method -eq "GET") {
                Send-JsonResponse $res 200 @{ ok = $true; serverTime = (Get-Date).ToString("o") }
                continue
            }

            if ($path -eq "/api/config" -and $method -eq "GET") {
                $db = Load-Db
                Send-JsonResponse $res 200 @{
                    settings            = $db.settings
                    visitorCategories   = @("General Visitor", "School Student", "College/University Student", "Other")
                    allowedSchoolIdTypes = $Script:AllowedSchoolIdTypes
                    verificationStatuses = @("PENDING VERIFICATION", "VERIFIED", "REJECTED", "EXPIRED")
                    timeSlots           = @(
                        "09:30 AM - 11:30 AM",
                        "11:00 AM - 01:30 PM",
                        "02:00 PM - 04:00 PM",
                        "03:30 PM - 05:30 PM"
                    )
                }
                continue
            }

            if ($path -eq "/api/availability" -and $method -eq "GET") {
                $db = Load-Db
                $qDate = $req.QueryString["date"]
                if ([string]::IsNullOrWhiteSpace($qDate)) {
                    $qDate = (Get-Date).ToString("yyyy-MM-dd")
                }
                $stats = Get-DateStats $db $qDate
                Send-JsonResponse $res 200 $stats
                continue
            }

            if ($path -eq "/api/quote" -and $method -eq "POST") {
                $db = Load-Db
                $body = Read-RequestBody $req
                if ($null -eq $body) {
                    Send-JsonResponse $res 400 @{ error = "Invalid JSON payload." }
                    continue
                }
                $quote = Calculate-BookingQuote $db $body
                Send-JsonResponse $res 200 $quote
                continue
            }

            if ($path -eq "/api/bookings" -and $method -eq "POST") {
                $db = Load-Db
                $body = Read-RequestBody $req
                if ($null -eq $body) {
                    Send-JsonResponse $res 400 @{ error = "Invalid booking payload." }
                    continue
                }
                $settings = $db.settings

                $visitDate = [string]$body.visitDate
                $timeSlot  = [string]$body.timeSlot
                if ([string]::IsNullOrWhiteSpace($visitDate) -or [string]::IsNullOrWhiteSpace($timeSlot)) {
                    Send-JsonResponse $res 400 @{ error = "Visit date and time slot are required." }
                    continue
                }

                $bookingType = [string]$body.bookingType
                if ([string]::IsNullOrWhiteSpace($bookingType)) { $bookingType = "INDIVIDUAL" }
                $visitorCategory = [string]$body.visitorCategory
                if ([string]::IsNullOrWhiteSpace($visitorCategory)) {
                    $visitorCategory = $(if ($bookingType -eq "SCHOOL_GROUP") { "School Student" } else { "General Visitor" })
                }

                $contactName   = [string]$body.contactName
                $contactMobile = [string]$body.contactMobile
                $contactEmail  = [string]$body.contactEmail
                if ([string]::IsNullOrWhiteSpace($contactName) -or [string]::IsNullOrWhiteSpace($contactMobile)) {
                    Send-JsonResponse $res 400 @{ error = "Contact name and mobile number are required." }
                    continue
                }

                $studentsIn = @()
                if ($null -ne $body.students) { $studentsIn = @($body.students) }

                if ($bookingType -eq "SCHOOL_GROUP") {
                    $sd = $body.schoolDetails
                    if ($null -eq $sd -or [string]::IsNullOrWhiteSpace([string]$sd.schoolName) -or [string]::IsNullOrWhiteSpace([string]$sd.schoolAddress) -or [string]::IsNullOrWhiteSpace([string]$sd.schoolContact) -or [string]::IsNullOrWhiteSpace([string]$sd.schoolEmail) -or [string]::IsNullOrWhiteSpace([string]$sd.teacherName) -or [string]::IsNullOrWhiteSpace([string]$sd.teacherMobile) -or [string]::IsNullOrWhiteSpace([string]$sd.purposeOfVisit)) {
                        Send-JsonResponse $res 400 @{ error = "School Group Visits require complete School Details (School Name, Address, Contact, Email, Teacher/Coordinator Name & Mobile, and Educational Purpose)." }
                        continue
                    }
                    if ([int]$body.schoolStudentCount -le 0 -and $studentsIn.Count -le 0) {
                        Send-JsonResponse $res 400 @{ error = "School Group Visit must include at least 1 school student." }
                        continue
                    }
                    if ($settings.schoolIdRequired -eq $true -and $studentsIn.Count -lt [int]$body.schoolStudentCount) {
                        Send-JsonResponse $res 400 @{ error = "Please add verification entries for all $([int]$body.schoolStudentCount) school students (individually or via CSV/Excel upload)." }
                        continue
                    }
                } elseif ([int]$body.schoolStudentCount -gt 0 -and $studentsIn.Count -lt [int]$body.schoolStudentCount) {
                    Send-JsonResponse $res 400 @{ error = "Please provide verification details for each school student ($([int]$body.schoolStudentCount))." }
                    continue
                }

                # Validate CSV bulk upload permission if tagged as csvUpload
                if ($body.usedCsvUpload -eq $true -and $settings.allowGroupCsvUpload -ne $true) {
                    Send-JsonResponse $res 403 @{ error = "Structured CSV/Excel student list upload is currently disabled by the administrator." }
                    continue
                }

                # Validate school students if present
                $studentValidationError = ""
                if ($studentsIn.Count -gt 0) {
                    foreach ($st in $studentsIn) {
                        $sName = [string]$st.fullName
                        $sClass = [string]$st.classGrade
                        $sSchool = [string]$st.schoolName
                        $sIdType = [string]$st.schoolIdType
                        $sIdRef = [string]$st.schoolIdRef

                        if ([string]::IsNullOrWhiteSpace($sName) -or [string]::IsNullOrWhiteSpace($sClass)) {
                            $studentValidationError = "Every school student must include Student Full Name and Class/Grade."
                            break
                        }

                        if ($bookingType -ne "SCHOOL_GROUP") {
                            if ([string]::IsNullOrWhiteSpace($st.dobOrAge) -or [string]::IsNullOrWhiteSpace($sSchool) -or [string]::IsNullOrWhiteSpace($st.schoolLocation) -or [string]::IsNullOrWhiteSpace($st.accompanyingAdultName) -or [string]::IsNullOrWhiteSpace($st.accompanyingAdultMobile)) {
                                $studentValidationError = "Individual school student bookings require DOB/Age, School Name, School Location, Class/Grade, and Accompanying Teacher/Adult details."
                                break
                            }
                        }

                        if ($settings.schoolIdRequired -eq $true) {
                            if ([string]::IsNullOrWhiteSpace($sIdType) -or -not ($Script:AllowedSchoolIdTypes -contains $sIdType)) {
                                $studentValidationError = "Valid School ID Proof is required. Accepted: Current School Identity Card, School-Issued Student ID, or School Enrollment / Identity Document. Government IDs such as Aadhaar are NOT accepted."
                                break
                            }
                            if (Test-IsDisallowedGovtId $sIdType $sIdRef) {
                                $studentValidationError = "Do NOT use Aadhaar or another government ID as proof of school student status. Provide a school-issued identification."
                                break
                            }
                            if ([string]::IsNullOrWhiteSpace($sIdRef) -and [string]::IsNullOrWhiteSpace([string]$st.proofFileData) -and [string]::IsNullOrWhiteSpace([string]$st.proofFileName)) {
                                $studentValidationError = "Please provide a School ID/reference number or attach valid School ID Proof for $sName."
                                break
                            }
                        }
                    }
                }
                if (-not [string]::IsNullOrWhiteSpace($studentValidationError)) {
                    Send-JsonResponse $res 400 @{ error = $studentValidationError }
                    continue
                }

                # Calculate quote and check capacity
                $quote = Calculate-BookingQuote $db $body

                if ($quote.totalRequestedPeople -le 0) {
                    Send-JsonResponse $res 400 @{ error = "At least one visitor must be included in the booking." }
                    continue
                }

                if ($quote.groupSizeExceeded -and $settings.schoolGroupApprovalMode -ne "admin_approval_required") {
                    Send-JsonResponse $res 400 @{ error = $quote.groupSizeMessage }
                    continue
                }

                if ($quote.capacityExceeded) {
                    if ($bookingType -eq "SCHOOL_GROUP" -and $quote.canRequestSpecialCapacity -and $body.requestSpecialCapacity -eq $true) {
                        # Allow submission as PENDING_SPECIAL_CAPACITY (never auto-confirm!)
                    } else {
                        Send-JsonResponse $res 409 @{
                            error            = $quote.capacityMessage
                            remainingSpaces  = $quote.dateStats.remainingPhysical
                            canRequestSpecial = $quote.canRequestSpecialCapacity
                        }
                        continue
                    }
                }

                $seq = $db.bookings.Count + 1001
                $rand = -join ((65..90) | Get-Random -Count 4 | ForEach-Object { [char]$_ })
                $bookingId = "BK-2026-$seq"
                $qrToken = "QR-$bookingId-$rand"

                $normalizedStudents = @()
                $idx = 1
                foreach ($st in $studentsIn) {
                    $stuId = "STU-$seq-$idx"
                    $stuRand = -join ((65..90) | Get-Random -Count 3 | ForEach-Object { [char]$_ })
                    $stuQr = "QR-$stuId-$stuRand"
                    $storedPath = ""
                    if (-not [string]::IsNullOrWhiteSpace([string]$st.proofFileData)) {
                        $storedPath = Save-ProofFile $bookingId $stuId ([string]$st.proofFileName) ([string]$st.proofFileData)
                    }
                    $initStatus = $(if ($settings.schoolStudentVerificationRequired -eq $true) { "PENDING VERIFICATION" } else { "VERIFIED" })

                    $sSchoolName = [string]$st.schoolName
                    if ([string]::IsNullOrWhiteSpace($sSchoolName) -and $null -ne $body.schoolDetails) {
                        $sSchoolName = [string]$body.schoolDetails.schoolName
                    }
                    $sSchoolLoc = [string]$st.schoolLocation
                    if ([string]::IsNullOrWhiteSpace($sSchoolLoc) -and $null -ne $body.schoolDetails) {
                        $sSchoolLoc = [string]$body.schoolDetails.schoolAddress
                    }
                    $sAdultName = [string]$st.accompanyingAdultName
                    if ([string]::IsNullOrWhiteSpace($sAdultName) -and $null -ne $body.schoolDetails) {
                        $sAdultName = [string]$body.schoolDetails.teacherName
                    }
                    $sAdultMob = [string]$st.accompanyingAdultMobile
                    if ([string]::IsNullOrWhiteSpace($sAdultMob) -and $null -ne $body.schoolDetails) {
                        $sAdultMob = [string]$body.schoolDetails.teacherMobile
                    }

                    $normalizedStudents += [PSCustomObject]@{
                        studentId               = $stuId
                        qrToken                 = $stuQr
                        fullName                = [string]$st.fullName
                        dobOrAge                = [string]$st.dobOrAge
                        schoolName              = $sSchoolName
                        schoolLocation          = $sSchoolLoc
                        classGrade              = [string]$st.classGrade
                        schoolIdType            = [string]$st.schoolIdType
                        schoolIdRef             = [string]$st.schoolIdRef
                        accompanyingAdultName   = $sAdultName
                        accompanyingAdultMobile = $sAdultMob
                        verificationStatus      = $initStatus
                        correctionNote          = ""
                        proofFileName           = [string]$st.proofFileName
                        proofStoredPath         = $storedPath
                        idPurged                = $false
                        checkInStatus           = "NOT_CHECKED_IN"
                    }
                    $idx++
                }

                $approvalStatus = "APPROVED"
                $bookingStatus = "CONFIRMED"
                if ($quote.capacityExceeded -and $body.requestSpecialCapacity -eq $true) {
                    $approvalStatus = "PENDING_SPECIAL_CAPACITY"
                    $bookingStatus = "PENDING_APPROVAL"
                } elseif ($bookingType -eq "SCHOOL_GROUP" -and $settings.schoolGroupApprovalMode -eq "admin_approval_required") {
                    $approvalStatus = "PENDING_ADMIN_APPROVAL"
                    $bookingStatus = "PENDING_APPROVAL"
                }

                $newBooking = [PSCustomObject]@{
                    bookingId               = $bookingId
                    qrToken                 = $qrToken
                    bookingType             = $bookingType
                    visitorCategory         = $visitorCategory
                    visitDate               = $visitDate
                    timeSlot                = $timeSlot
                    contactName             = $contactName
                    contactMobile           = $contactMobile
                    contactEmail            = $contactEmail
                    generalCount            = $quote.generalCount
                    collegeCount            = $quote.collegeCount
                    otherCount              = $quote.otherCount
                    schoolStudentCount      = $quote.schoolStudentCount
                    teacherAdultCount       = $quote.teacherAdultCount
                    schoolDetails           = $body.schoolDetails
                    students                = @($normalizedStudents)
                    status                  = $bookingStatus
                    approvalStatus          = $approvalStatus
                    specialCapacityApproved = $false
                    extraSpacesApproved     = 0
                    checkInStatus           = "NOT_CHECKED_IN"
                    checkedInAt             = $null
                    checkedOutAt            = $null
                    pricing                 = @{
                        generalFreeCount       = $quote.generalFreeCount
                        generalPaidCount       = $quote.generalPaidCount
                        generalAmount          = $quote.generalAmount
                        teacherAmount          = $quote.teacherAmount
                        schoolStudentFreeCount = $quote.verifiedStudents
                        schoolStudentAmount    = $quote.schoolStudentAmount
                        totalAmount            = $quote.totalAmount
                    }
                    createdAt               = (Get-Date).ToString("o")
                    updatedAt               = (Get-Date).ToString("o")
                }

                $list = [System.Collections.ArrayList]@($db.bookings)
                $list.Add($newBooking) | Out-Null
                $db.bookings = @($list)
                Add-AuditLog $db $contactName "BOOKING_CREATED" "$bookingId ($bookingType) for $visitDate ($($quote.totalRequestedPeople) visitors)"
                Save-Db $db

                Send-JsonResponse $res 201 @{
                    booking = (Sanitize-BookingForPublic $newBooking $true)
                    quote   = $quote
                }
                continue
            }

            if ($path -eq "/api/bookings/lookup" -and $method -eq "GET") {
                $db = Load-Db
                $bookingId = [string]$req.QueryString["bookingId"]
                $contact   = [string]$req.QueryString["contact"]
                if ([string]::IsNullOrWhiteSpace($bookingId)) {
                    Send-JsonResponse $res 400 @{ error = "Booking ID is required." }
                    continue
                }
                $found = $db.bookings | Where-Object { $_.bookingId -eq $bookingId.Trim() } | Select-Object -First 1
                if ($null -eq $found) {
                    Send-JsonResponse $res 404 @{ error = "Booking not found." }
                    continue
                }
                if (-not [string]::IsNullOrWhiteSpace($contact)) {
                    $c = $contact.Trim().ToLowerInvariant()
                    $mMatch = ($found.contactMobile -and $found.contactMobile.Trim().ToLowerInvariant() -eq $c)
                    $eMatch = ($found.contactEmail -and $found.contactEmail.Trim().ToLowerInvariant() -eq $c)
                    $tMatch = ($found.schoolDetails -and $found.schoolDetails.teacherMobile -and $found.schoolDetails.teacherMobile.Trim().ToLowerInvariant() -eq $c)
                    if (-not ($mMatch -or $eMatch -or $tMatch)) {
                        Send-JsonResponse $res 403 @{ error = "Contact mobile or email does not match this booking." }
                        continue
                    }
                }
                $quote = Calculate-BookingQuote $db @{
                    visitDate          = $found.visitDate
                    bookingType        = $found.bookingType
                    generalCount       = $found.generalCount
                    collegeCount       = $found.collegeCount
                    otherCount         = $found.otherCount
                    schoolStudentCount = $found.schoolStudentCount
                    teacherAdultCount  = $found.teacherAdultCount
                    students           = @($found.students)
                }
                Send-JsonResponse $res 200 @{
                    booking = (Sanitize-BookingForPublic $found $true)
                    quote   = $quote
                }
                continue
            }

            if ($path -match "^/api/bookings/([^/]+)/correct$" -and $method -eq "PUT") {
                $bId = $Matches[1]
                $db = Load-Db
                $body = Read-RequestBody $req
                $booking = $db.bookings | Where-Object { $_.bookingId -eq $bId } | Select-Object -First 1
                if ($null -eq $booking) {
                    Send-JsonResponse $res 404 @{ error = "Booking not found." }
                    continue
                }
                if ($null -eq $body -or [string]::IsNullOrWhiteSpace([string]$body.studentId)) {
                    Send-JsonResponse $res 400 @{ error = "Student ID and updated details are required." }
                    continue
                }
                $student = @($booking.students) | Where-Object { $_.studentId -eq $body.studentId } | Select-Object -First 1
                if ($null -eq $student) {
                    Send-JsonResponse $res 404 @{ error = "Student record not found." }
                    continue
                }
                $sIdType = [string]$body.schoolIdType
                $sIdRef  = [string]$body.schoolIdRef
                if ($db.settings.schoolIdRequired -eq $true) {
                    if ([string]::IsNullOrWhiteSpace($sIdType) -or -not ($Script:AllowedSchoolIdTypes -contains $sIdType)) {
                        Send-JsonResponse $res 400 @{ error = "Please select a valid School-issued ID proof type. Aadhaar and government IDs are not accepted." }
                        continue
                    }
                    if (Test-IsDisallowedGovtId $sIdType $sIdRef) {
                        Send-JsonResponse $res 400 @{ error = "Do NOT use Aadhaar or another government ID as proof of school student status." }
                        continue
                    }
                }
                if (-not [string]::IsNullOrWhiteSpace([string]$body.fullName)) { $student.fullName = [string]$body.fullName }
                if (-not [string]::IsNullOrWhiteSpace([string]$body.classGrade)) { $student.classGrade = [string]$body.classGrade }
                if (-not [string]::IsNullOrWhiteSpace([string]$body.schoolName)) { $student.schoolName = [string]$body.schoolName }
                if (-not [string]::IsNullOrWhiteSpace($sIdType)) { $student.schoolIdType = $sIdType }
                if (-not [string]::IsNullOrWhiteSpace($sIdRef)) { $student.schoolIdRef = $sIdRef }
                if (-not [string]::IsNullOrWhiteSpace([string]$body.proofFileData)) {
                    $student.proofStoredPath = Save-ProofFile $booking.bookingId $student.studentId ([string]$body.proofFileName) ([string]$body.proofFileData)
                    $student.proofFileName = [string]$body.proofFileName
                }
                $student.verificationStatus = "PENDING VERIFICATION"
                $student.correctionNote = "Resubmitted by coordinator on $((Get-Date).ToString('yyyy-MM-dd HH:mm'))"
                $booking.updatedAt = (Get-Date).ToString("o")

                Recalculate-BookingPricing $db $booking
                Add-AuditLog $db $booking.contactName "CORRECTION_RESUBMITTED" "Updated student $($student.fullName) in $($booking.bookingId)"
                Save-Db $db

                Send-JsonResponse $res 200 @{
                    message = "Student details updated and resubmitted for verification."
                    booking = (Sanitize-BookingForPublic $booking $true)
                }
                continue
            }

            # --- AUTH ROUTES ---
            if ($path -eq "/api/auth/login" -and $method -eq "POST") {
                $db = Load-Db
                $body = Read-RequestBody $req
                if ($null -eq $body) {
                    Send-JsonResponse $res 400 @{ error = "Username and password required." }
                    continue
                }
                $u = Find-ValidUser $db ([string]$body.username) ([string]$body.password)
                if ($null -eq $u) {
                    Send-JsonResponse $res 401 @{ error = "Invalid username or password." }
                    continue
                }
                $tok = [guid]::NewGuid().ToString("N")
                $Script:Sessions[$tok] = @{
                    username  = $u.username
                    role      = $u.role
                    name      = $u.name
                    expiresAt = (Get-Date).AddHours(12)
                }
                Send-JsonResponse $res 200 @{
                    token    = $tok
                    username = $u.username
                    role     = $u.role
                    name     = $u.name
                }
                continue
            }

            if ($path -eq "/api/auth/me" -and $method -eq "GET") {
                $sess = Get-AuthSession $req
                if ($null -eq $sess) {
                    Send-JsonResponse $res 401 @{ error = "Not authenticated." }
                    continue
                }
                Send-JsonResponse $res 200 @{
                    username = $sess.username
                    role     = $sess.role
                    name     = $sess.name
                }
                continue
            }

            if ($path -eq "/api/auth/logout" -and $method -eq "POST") {
                $tok = $req.Headers["X-Auth-Token"]
                if ($tok -and $Script:Sessions.ContainsKey($tok)) {
                    $Script:Sessions.Remove($tok)
                }
                Send-JsonResponse $res 200 @{ ok = $true }
                continue
            }

            # --- GATE STAFF ROUTES (staff or admin) ---
            if ($path -eq "/api/gate/scan" -and $method -eq "GET") {
                $sess = Get-AuthSession $req
                if ($null -eq $sess) {
                    Send-JsonResponse $res 401 @{ error = "Staff or Admin login required to scan entry QR passes." }
                    continue
                }
                $db = Load-Db
                $token = [string]$req.QueryString["token"]
                if ([string]::IsNullOrWhiteSpace($token)) {
                    Send-JsonResponse $res 400 @{ error = "QR token or Booking ID is required." }
                    continue
                }
                $q = $token.Trim()
                $matchedBooking = $null
                $matchedStudent = $null

                foreach ($b in @($db.bookings)) {
                    if ($b.qrToken -eq $q -or $b.bookingId -eq $q) {
                        $matchedBooking = $b
                        break
                    }
                    foreach ($st in @($b.students)) {
                        if ($st.qrToken -eq $q) {
                            $matchedBooking = $b
                            $matchedStudent = $st
                            break
                        }
                    }
                    if ($null -ne $matchedBooking) { break }
                }

                if ($null -eq $matchedBooking) {
                    Send-JsonResponse $res 404 @{ error = "No booking found for QR token '$q'." }
                    continue
                }

                # STRICT PRIVACY: Never expose student ID numbers on gate scan response!
                $schoolName = $(if ($matchedBooking.schoolDetails -and $matchedBooking.schoolDetails.schoolName) { $matchedBooking.schoolDetails.schoolName } else { $matchedBooking.visitorCategory })
                $coordName  = $(if ($matchedBooking.schoolDetails -and $matchedBooking.schoolDetails.teacherName) { $matchedBooking.schoolDetails.teacherName } else { $matchedBooking.contactName })

                Send-JsonResponse $res 200 @{
                    scanType           = $(if ($null -ne $matchedStudent) { "INDIVIDUAL_PASS" } else { "GROUP_OR_BOOKING_PASS" })
                    bookingId          = $matchedBooking.bookingId
                    qrToken            = $matchedBooking.qrToken
                    bookingType        = $matchedBooking.bookingType
                    schoolName         = $schoolName
                    teacherCoordinator = $coordName
                    numberOfStudents   = [int]$matchedBooking.schoolStudentCount
                    numberOfAdults     = ([int]$matchedBooking.teacherAdultCount + [int]$matchedBooking.generalCount + [int]$matchedBooking.collegeCount + [int]$matchedBooking.otherCount)
                    visitDate          = $matchedBooking.visitDate
                    timeSlot           = $matchedBooking.timeSlot
                    verificationStatus = (Get-GroupVerificationSummary $matchedBooking)
                    approvalStatus     = $matchedBooking.approvalStatus
                    checkInStatus      = $matchedBooking.checkInStatus
                    checkedInAt        = $matchedBooking.checkedInAt
                    checkedOutAt       = $matchedBooking.checkedOutAt
                    studentPass        = $(if ($null -ne $matchedStudent) {
                        @{
                            studentId          = $matchedStudent.studentId
                            fullName           = $matchedStudent.fullName
                            classGrade         = $matchedStudent.classGrade
                            verificationStatus = $matchedStudent.verificationStatus
                            checkInStatus      = $matchedStudent.checkInStatus
                        }
                    } else { $null })
                }
                continue
            }

            if ($path -eq "/api/gate/checkin" -and $method -eq "POST") {
                $sess = Get-AuthSession $req
                if ($null -eq $sess) {
                    Send-JsonResponse $res 401 @{ error = "Staff or Admin login required." }
                    continue
                }
                $db = Load-Db
                $body = Read-RequestBody $req
                if ($null -eq $body -or [string]::IsNullOrWhiteSpace([string]$body.bookingId)) {
                    Send-JsonResponse $res 400 @{ error = "Booking ID and action are required." }
                    continue
                }
                $booking = $db.bookings | Where-Object { $_.bookingId -eq [string]$body.bookingId } | Select-Object -First 1
                if ($null -eq $booking) {
                    Send-JsonResponse $res 404 @{ error = "Booking not found." }
                    continue
                }
                if ($booking.approvalStatus -ne "APPROVED") {
                    Send-JsonResponse $res 409 @{ error = "Booking is not yet approved ($($booking.approvalStatus))." }
                    continue
                }

                $action = ([string]$body.action).ToUpperInvariant()
                $nowIso = (Get-Date).ToString("o")

                if ($action -eq "GROUP CHECKED IN" -or $action -eq "CHECK_IN") {
                    $booking.checkInStatus = "GROUP CHECKED IN"
                    $booking.checkedInAt = $nowIso
                    foreach ($st in @($booking.students)) {
                        $st.checkInStatus = "GROUP CHECKED IN"
                    }
                } elseif ($action -eq "GROUP CHECKED OUT" -or $action -eq "CHECK_OUT") {
                    $booking.checkInStatus = "GROUP CHECKED OUT"
                    $booking.checkedOutAt = $nowIso
                    foreach ($st in @($booking.students)) {
                        $st.checkInStatus = "GROUP CHECKED OUT"
                    }
                } else {
                    Send-JsonResponse $res 400 @{ error = "Invalid check-in action. Use 'GROUP CHECKED IN' or 'GROUP CHECKED OUT'." }
                    continue
                }

                $booking.updatedAt = $nowIso
                Add-AuditLog $db $sess.username "GATE_$($action -replace ' ','_')" "$($booking.bookingId) marked $($booking.checkInStatus)"
                Save-Db $db

                Send-JsonResponse $res 200 @{
                    bookingId     = $booking.bookingId
                    checkInStatus = $booking.checkInStatus
                    checkedInAt   = $booking.checkedInAt
                    checkedOutAt  = $booking.checkedOutAt
                }
                continue
            }

            # --- ADMIN ROUTES (admin role strictly required) ---
            if ($path.StartsWith("/api/admin/")) {
                $sess = Get-AuthSession $req
                if ($null -eq $sess -or $sess.role -ne "admin") {
                    Send-JsonResponse $res 403 @{ error = "Authorized administrator access required." }
                    continue
                }

                if ($path -eq "/api/admin/overview" -and $method -eq "GET") {
                    $db = Load-Db
                    $qDate = $req.QueryString["date"]
                    if ([string]::IsNullOrWhiteSpace($qDate)) {
                        $qDate = (Get-Date).ToString("yyyy-MM-dd")
                    }
                    $stats = Get-DateStats $db $qDate
                    $bookingsList = @()
                    foreach ($b in @($db.bookings)) {
                        $bookingsList += (Sanitize-BookingForPublic $b $false)
                    }
                    Send-JsonResponse $res 200 @{
                        dateStats = $stats
                        settings  = $db.settings
                        bookings  = @($bookingsList)
                        auditLogs = @($db.auditLogs | Select-Object -First 30)
                    }
                    continue
                }

                if ($path -eq "/api/admin/verifications" -and $method -eq "GET") {
                    $db = Load-Db
                    $rows = @()
                    foreach ($b in @($db.bookings)) {
                        foreach ($st in @($b.students)) {
                            # Minimal necessary verification columns; no unnecessary sensitive info like DOB/home address
                            $rows += [PSCustomObject]@{
                                bookingId          = $b.bookingId
                                studentId          = $st.studentId
                                schoolName         = $(if ($st.schoolName) { $st.schoolName } elseif ($b.schoolDetails) { $b.schoolDetails.schoolName } else { "-" })
                                studentName        = $st.fullName
                                classGrade         = $st.classGrade
                                schoolIdType       = $st.schoolIdType
                                schoolIdRef        = $(if ($st.idPurged) { "[PURGED]" } else { $st.schoolIdRef })
                                visitDate          = $b.visitDate
                                verificationStatus = $st.verificationStatus
                                correctionNote     = $st.correctionNote
                                hasProofFile       = (-not [string]::IsNullOrWhiteSpace([string]$st.proofStoredPath))
                                proofFileName      = $st.proofFileName
                            }
                        }
                    }
                    Send-JsonResponse $res 200 @{ verifications = @($rows) }
                    continue
                }

                if ($path -eq "/api/admin/verifications/action" -and $method -eq "POST") {
                    $db = Load-Db
                    $body = Read-RequestBody $req
                    if ($null -eq $body) {
                        Send-JsonResponse $res 400 @{ error = "Invalid payload." }
                        continue
                    }
                    $booking = $db.bookings | Where-Object { $_.bookingId -eq [string]$body.bookingId } | Select-Object -First 1
                    if ($null -eq $booking) {
                        Send-JsonResponse $res 404 @{ error = "Booking not found." }
                        continue
                    }
                    $student = @($booking.students) | Where-Object { $_.studentId -eq [string]$body.studentId } | Select-Object -First 1
                    if ($null -eq $student) {
                        Send-JsonResponse $res 404 @{ error = "Student not found." }
                        continue
                    }

                    $act = ([string]$body.action).ToUpperInvariant()
                    $note = [string]$body.note
                    $actionErr = ""
                    switch ($act) {
                        "VERIFY" {
                            $student.verificationStatus = "VERIFIED"
                            $student.correctionNote = $note
                        }
                        "REJECT" {
                            $student.verificationStatus = "REJECTED"
                            $student.correctionNote = $(if ([string]::IsNullOrWhiteSpace($note)) { "School student eligibility could not be verified. Please contact the administrator." } else { $note })
                        }
                        "REQUEST CORRECTION" {
                            $student.verificationStatus = "REJECTED"
                            $student.correctionNote = $(if ([string]::IsNullOrWhiteSpace($note)) { "Correction requested: Please upload valid school-issued student ID details." } else { "Correction requested: $note" })
                        }
                        "REQUEST_CORRECTION" {
                            $student.verificationStatus = "REJECTED"
                            $student.correctionNote = $(if ([string]::IsNullOrWhiteSpace($note)) { "Correction requested: Please upload valid school-issued student ID details." } else { "Correction requested: $note" })
                        }
                        "EXPIRE" {
                            $student.verificationStatus = "EXPIRED"
                            $student.correctionNote = $(if ([string]::IsNullOrWhiteSpace($note)) { "School ID document is expired. Please provide current academic year school ID." } else { $note })
                        }
                        default {
                            $actionErr = "Invalid verification action."
                        }
                    }
                    if (-not [string]::IsNullOrWhiteSpace($actionErr)) {
                        Send-JsonResponse $res 400 @{ error = $actionErr }
                        continue
                    }

                    $booking.updatedAt = (Get-Date).ToString("o")
                    Recalculate-BookingPricing $db $booking
                    Add-AuditLog $db $sess.username "VERIFY_$act" "Set $($student.fullName) ($($booking.bookingId)) to $($student.verificationStatus)"
                    Save-Db $db

                    Send-JsonResponse $res 200 @{
                        ok                 = $true
                        bookingId          = $booking.bookingId
                        studentId          = $student.studentId
                        verificationStatus = $student.verificationStatus
                        pricing            = $booking.pricing
                    }
                    continue
                }

                if ($path -match "^/api/admin/proof/([^/]+)/([^/]+)$" -and $method -eq "GET") {
                    $bId = $Matches[1]
                    $sId = $Matches[2]
                    $db = Load-Db
                    $booking = $db.bookings | Where-Object { $_.bookingId -eq $bId } | Select-Object -First 1
                    $student = $(if ($booking) { @($booking.students) | Where-Object { $_.studentId -eq $sId } | Select-Object -First 1 } else { $null })
                    if ($null -eq $student -or [string]::IsNullOrWhiteSpace([string]$student.proofStoredPath)) {
                        Send-JsonResponse $res 404 @{ error = "Proof file not found." }
                        continue
                    }
                    $filePath = Join-Path $PrivateIdDir $student.proofStoredPath
                    if (-not (Test-Path $filePath)) {
                        Send-JsonResponse $res 404 @{ error = "Proof file missing on disk." }
                        continue
                    }
                    $ext = [System.IO.Path]::GetExtension($filePath)
                    Send-FileResponse $res $filePath (Get-MimeType $ext)
                    continue
                }

                if ($path -eq "/api/admin/groups" -and $method -eq "GET") {
                    $db = Load-Db
                    $groups = @($db.bookings | Where-Object { $_.bookingType -eq "SCHOOL_GROUP" } | ForEach-Object { Sanitize-BookingForPublic $_ $false })
                    Send-JsonResponse $res 200 @{ groups = @($groups) }
                    continue
                }

                if ($path -eq "/api/admin/groups/action" -and $method -eq "POST") {
                    $db = Load-Db
                    $body = Read-RequestBody $req
                    $booking = $db.bookings | Where-Object { $_.bookingId -eq [string]$body.bookingId } | Select-Object -First 1
                    if ($null -eq $booking) {
                        Send-JsonResponse $res 404 @{ error = "Group booking not found." }
                        continue
                    }
                    $act = ([string]$body.action).ToUpperInvariant()
                    if ($act -eq "APPROVE") {
                        if ($body.grantSpecialCapacity -eq $true) {
                            $stats = Get-DateStats $db $booking.visitDate
                            $needed = Get-BookingPeopleCount $booking
                            $extra = [Math]::Max(0, $needed - $stats.remainingPhysical)
                            if ($extra -gt [int]$db.settings.schoolGroupExtraCapacityLimit) {
                                Send-JsonResponse $res 400 @{ error = "Requested extra spaces ($extra) exceed configured additional capacity limit ($($db.settings.schoolGroupExtraCapacityLimit))." }
                                continue
                            }
                            $booking.specialCapacityApproved = $true
                            $booking.extraSpacesApproved = $extra
                        }
                        $booking.approvalStatus = "APPROVED"
                        $booking.status = "CONFIRMED"
                    } elseif ($act -eq "REJECT") {
                        $booking.approvalStatus = "REJECTED"
                        $booking.status = "REJECTED"
                    } else {
                        Send-JsonResponse $res 400 @{ error = "Invalid group action." }
                        continue
                    }
                    $booking.updatedAt = (Get-Date).ToString("o")
                    Add-AuditLog $db $sess.username "GROUP_$act" "$($booking.bookingId) ($($booking.approvalStatus))"
                    Save-Db $db
                    Send-JsonResponse $res 200 @{ ok = $true; booking = (Sanitize-BookingForPublic $booking $false) }
                    continue
                }

                if ($path -eq "/api/admin/settings" -and $method -eq "GET") {
                    $db = Load-Db
                    Send-JsonResponse $res 200 @{ settings = $db.settings }
                    continue
                }

                if ($path -eq "/api/admin/settings" -and $method -eq "PUT") {
                    $db = Load-Db
                    $body = Read-RequestBody $req
                    if ($null -eq $body) {
                        Send-JsonResponse $res 400 @{ error = "Settings payload required." }
                        continue
                    }
                    $s = $db.settings
                    if ($null -ne $body.campusName) { $s.campusName = [string]$body.campusName }
                    if ($null -ne $body.generalFreeQuotaPerDay) { $s.generalFreeQuotaPerDay = [Math]::Max(0, [int]$body.generalFreeQuotaPerDay) }
                    if ($null -ne $body.generalPriceAfterQuota) { $s.generalPriceAfterQuota = [Math]::Max(0, [int]$body.generalPriceAfterQuota) }
                    if ($null -ne $body.schoolStudentPrice) { $s.schoolStudentPrice = [Math]::Max(0, [int]$body.schoolStudentPrice) }
                    if ($null -ne $body.schoolIdRequired) { $s.schoolIdRequired = [bool]$body.schoolIdRequired }
                    if ($null -ne $body.schoolStudentVerificationRequired) { $s.schoolStudentVerificationRequired = [bool]$body.schoolStudentVerificationRequired }
                    if ($null -ne $body.maxPhysicalCapacityPerDay) { $s.maxPhysicalCapacityPerDay = [Math]::Max(1, [int]$body.maxPhysicalCapacityPerDay) }
                    if ($null -ne $body.maxSchoolGroupSize) { $s.maxSchoolGroupSize = [Math]::Max(1, [int]$body.maxSchoolGroupSize) }
                    if ($null -ne $body.teacherPricingMode) { $s.teacherPricingMode = [string]$body.teacherPricingMode }
                    if ($null -ne $body.teacherCustomPrice) { $s.teacherCustomPrice = [Math]::Max(0, [int]$body.teacherCustomPrice) }
                    if ($null -ne $body.schoolGroupApprovalMode) { $s.schoolGroupApprovalMode = [string]$body.schoolGroupApprovalMode }
                    if ($null -ne $body.allowSchoolGroupExtraCapacity) { $s.allowSchoolGroupExtraCapacity = [bool]$body.allowSchoolGroupExtraCapacity }
                    if ($null -ne $body.schoolGroupExtraCapacityLimit) { $s.schoolGroupExtraCapacityLimit = [Math]::Max(0, [int]$body.schoolGroupExtraCapacityLimit) }
                    if ($null -ne $body.allowGroupCsvUpload) { $s.allowGroupCsvUpload = [bool]$body.allowGroupCsvUpload }
                    if ($null -ne $body.studentIdRetentionDays) { $s.studentIdRetentionDays = [Math]::Max(1, [int]$body.studentIdRetentionDays) }

                    Add-AuditLog $db $sess.username "SETTINGS_UPDATED" "Administrator updated campus booking, capacity & pricing rules."
                    Save-Db $db
                    Send-JsonResponse $res 200 @{ settings = $db.settings }
                    continue
                }

                if ($path -eq "/api/admin/credentials" -and $method -eq "PUT") {
                    $db = Load-Db
                    $body = Read-RequestBody $req
                    if ($null -eq $body -or [string]::IsNullOrWhiteSpace([string]$body.password)) {
                        Send-JsonResponse $res 400 @{ error = "Role and new password (min 6 characters) are required." }
                        continue
                    }
                    $role = ([string]$body.role).ToLowerInvariant()
                    if ($role -ne "admin" -and $role -ne "staff") {
                        Send-JsonResponse $res 400 @{ error = "Role must be 'admin' or 'staff'." }
                        continue
                    }
                    $newPass = [string]$body.password
                    if ($newPass.Length -lt 6) {
                        Send-JsonResponse $res 400 @{ error = "Password must be at least 6 characters." }
                        continue
                    }
                    $newUser = [string]$body.username
                    if ([string]::IsNullOrWhiteSpace($newUser)) {
                        $existing = if ($db.users) { @($db.users) | Where-Object { $_.role -eq $role } | Select-Object -First 1 } else { $null }
                        $newUser = if ($existing) { $existing.username } else { $role }
                    }
                    $displayName = if ($role -eq "admin") { "Campus Administrator" } else { "Entry Gate Staff" }
                    $usersList = [System.Collections.ArrayList]@()
                    if ($null -ne $db.users) {
                        foreach ($eu in @($db.users)) {
                            if ($eu.role -ne $role) { $usersList.Add($eu) | Out-Null }
                        }
                    }
                    $usersList.Add([PSCustomObject]@{
                        role         = $role
                        username     = $newUser.Trim()
                        passwordHash = (Get-Sha256Hex $newPass)
                        name         = $displayName
                    }) | Out-Null
                    $db | Add-Member -NotePropertyName users -NotePropertyValue @($usersList) -Force
                    Add-AuditLog $db $sess.username "CREDENTIALS_UPDATED" "Updated login credentials for role '$role' (username: $($newUser.Trim()))."
                    Save-Db $db
                    Send-JsonResponse $res 200 @{ ok = $true; message = "Updated $role credentials (username: $($newUser.Trim())). Use new credentials on next login." }
                    continue
                }

                if ($path -eq "/api/admin/privacy/purge" -and $method -eq "POST") {
                    $db = Load-Db
                    $days = [int]$db.settings.studentIdRetentionDays
                    $cutoff = (Get-Date).AddDays(-$days).ToString("yyyy-MM-dd")
                    $purgedCount = 0
                    foreach ($b in @($db.bookings)) {
                        if ($b.visitDate -lt $cutoff) {
                            foreach ($st in @($b.students)) {
                                if (-not $st.idPurged) {
                                    $st.schoolIdRef = ""
                                    if (-not [string]::IsNullOrWhiteSpace([string]$st.proofStoredPath)) {
                                        $p = Join-Path $PrivateIdDir $st.proofStoredPath
                                        if (Test-Path $p) { Remove-Item $p -Force }
                                        $st.proofStoredPath = ""
                                    }
                                    $st.proofFileName = ""
                                    $st.idPurged = $true
                                    $purgedCount++
                                }
                            }
                        }
                    }
                    Add-AuditLog $db $sess.username "PRIVACY_PURGE" "Purged $purgedCount student ID records older than $days days (before $cutoff)."
                    Save-Db $db
                    Send-JsonResponse $res 200 @{ purgedCount = $purgedCount; cutoffDate = $cutoff }
                    continue
                }
            }

            if ($path.StartsWith("/api/")) {
                Send-JsonResponse $res 404 @{ error = "API endpoint not found: $method $path" }
                continue
            }

            # --- STATIC FILE SERVING ---
            $rel = $(if ($path -eq "/") { "index.html" } else { $path.TrimStart('/') -replace '/', '\' })
            $targetFile = Join-Path $PublicDir $rel
            if (-not (Test-Path $targetFile -PathType Leaf)) {
                $targetFile = Join-Path $PublicDir "index.html"
            }
            $ext = [System.IO.Path]::GetExtension($targetFile)
            Send-FileResponse $res $targetFile (Get-MimeType $ext)
        }
        catch {
            Write-Warning "Error handling $($req.HttpMethod) $($req.Url.AbsolutePath): $_"
            try {
                Send-JsonResponse $res 500 @{ error = $_.Exception.Message }
            } catch {}
        }
    }
}
finally {
    $listener.Stop()
    $listener.Close()
}

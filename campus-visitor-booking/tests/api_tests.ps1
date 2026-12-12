$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ServerScript = Join-Path $RootDir "server.ps1"
$TempDataDir = Join-Path $RootDir "tests\_temp_data"
if (Test-Path $TempDataDir) { Remove-Item $TempDataDir -Recurse -Force }
New-Item -ItemType Directory -Path $TempDataDir -Force | Out-Null

$Port = 3099
$BaseUrl = "http://localhost:$Port"

$rs = [runspacefactory]::CreateRunspace()
$rs.Open()
$psServer = [powershell]::Create()
$psServer.Runspace = $rs
$null = $psServer.AddScript({
    param($scriptPath, $port, $dataDir)
    & $scriptPath -Port $port -DataDir $dataDir
}).AddArgument($ServerScript).AddArgument($Port).AddArgument($TempDataDir)
$asyncHandle = $psServer.BeginInvoke()

$passed = 0
$failed = 0

function Assert-True($cond, [string]$msg) {
    if ($cond) {
        Write-Host "  [PASS] $msg" -ForegroundColor Green
        $script:passed++
    } else {
        Write-Host "  [FAIL] $msg" -ForegroundColor Red
        $script:failed++
    }
}

function Invoke-Api([string]$method, [string]$path, $body = $null, [string]$token = "") {
    $headers = @{}
    if ($token) { $headers["X-Auth-Token"] = $token }
    $uri = "$BaseUrl$path"
    try {
        if ($null -ne $body) {
            $json = $body | ConvertTo-Json -Depth 10
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            $res = Invoke-RestMethod -Uri $uri -Method $method -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bytes
        } else {
            $res = Invoke-RestMethod -Uri $uri -Method $method -Headers $headers
        }
        return @{ status = 200; data = $res }
    }
    catch {
        $resp = $_.Exception.Response
        $code = 0
        $errData = $null
        $txt = ""
        if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
            $txt = $_.ErrorDetails.Message
        } elseif ($resp) {
            $sr = [System.IO.StreamReader]::new($resp.GetResponseStream())
            $txt = $sr.ReadToEnd()
            $sr.Close()
        }
        if ($resp) {
            $code = [int]$resp.StatusCode
        }
        if ($txt) {
            try { $errData = $txt | ConvertFrom-Json } catch { $errData = $txt }
        }
        return @{ status = $code; error = $errData }
    }
}

try {
    # Wait for server
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 300
        if ($psServer.HadErrors) {
            $errMsgs = ($psServer.Streams.Error | ForEach-Object { $_.ToString() }) -join "`n"
            throw "Server runspace failed: $errMsgs"
        }
        $h = Invoke-Api "GET" "/api/health"
        if ($h.status -eq 200 -and $h.data.ok) { $ready = $true; break }
    }
    if (-not $ready) { throw "Test server did not start in time." }
    Write-Host "Running Campus Visitor Booking Automated Tests..." -ForegroundColor Cyan

    # 1. Config & Categories
    $cfg = Invoke-Api "GET" "/api/config"
    Assert-True ($cfg.status -eq 200) "GET /api/config returns 200"
    Assert-True ($cfg.data.visitorCategories.Count -eq 4 -and $cfg.data.visitorCategories[1] -eq "School Student") "4 visitor categories include School Student"
    Assert-True ($cfg.data.settings.generalFreeQuotaPerDay -eq 100 -and $cfg.data.settings.generalPriceAfterQuota -eq 10 -and $cfg.data.settings.maxPhysicalCapacityPerDay -eq 300) "Default configurable settings match spec (100, 10, 300)"

    # 2. Pricing Examples 1, 2, 3 on fresh future date
    $freshDate = (Get-Date).AddDays(10).ToString("yyyy-MM-dd")
    $q1 = Invoke-Api "POST" "/api/quote" @{ visitDate = $freshDate; generalCount = 98; schoolStudentCount = 10 }
    Assert-True ($q1.data.generalFreeCount -eq 98 -and $q1.data.generalPaidCount -eq 0 -and $q1.data.totalAmount -eq 0) "Example 1: 98 General + 10 School = Total 0"

    $q2 = Invoke-Api "POST" "/api/quote" @{ visitDate = $freshDate; generalCount = 105; schoolStudentCount = 10 }
    Assert-True ($q2.data.generalFreeCount -eq 100 -and $q2.data.generalPaidCount -eq 5 -and $q2.data.generalAmount -eq 50 -and $q2.data.totalAmount -eq 50) "Example 2: 105 General + 10 School = Total 50"

    $q3 = Invoke-Api "POST" "/api/quote" @{ visitDate = $freshDate; generalCount = 150; schoolStudentCount = 30 }
    Assert-True ($q3.data.generalFreeCount -eq 100 -and $q3.data.generalPaidCount -eq 50 -and $q3.data.generalAmount -eq 500 -and $q3.data.totalAmount -eq 500) "Example 3: 150 General + 30 School = Total 500"

    # 3. Exhausted quota date (tomorrow has 100 general + 1 teacher = 101 used general quota)
    $tomorrow = (Get-Date).AddDays(1).ToString("yyyy-MM-dd")
    $qTom = Invoke-Api "POST" "/api/quote" @{ visitDate = $tomorrow; generalCount = 5; schoolStudentCount = 3 }
    Assert-True ($qTom.data.generalFreeCount -eq 0 -and $qTom.data.generalPaidCount -eq 5 -and $qTom.data.totalAmount -eq 50) "Daily quota exhausted: 5 General + 3 School = Total 50 (school students remain FREE)"

    # 4. Reject Aadhaar / Government ID as School ID proof
    $badBooking = Invoke-Api "POST" "/api/bookings" @{
        bookingType = "INDIVIDUAL"
        visitorCategory = "School Student"
        visitDate = $freshDate
        timeSlot = "09:30 AM - 11:30 AM"
        contactName = "Parent Test"
        contactMobile = "9876500001"
        generalCount = 0
        schoolStudentCount = 1
        students = @(
            @{
                fullName = "Test Kid"
                dobOrAge = "12"
                schoolName = "ABC School"
                schoolLocation = "Pune"
                classGrade = "Grade 7"
                schoolIdType = "Aadhaar Card"
                schoolIdRef = "1234-5678-9012"
                accompanyingAdultName = "Parent Test"
                accompanyingAdultMobile = "9876500001"
            }
        )
    }
    Assert-True ($badBooking.status -eq 400) "Rejects Aadhaar Card as valid school student proof (HTTP 400)"

    # 5. Physical Capacity Hard Cap (Day+2 has 298/300 occupied -> 10 school students must fail with exact message)
    $dayAfter = (Get-Date).AddDays(2).ToString("yyyy-MM-dd")
    $capStudents = @()
    for ($k = 1; $k -le 10; $k++) {
        $capStudents += @{
            fullName = "Student $k"
            classGrade = "Grade 8"
            schoolIdType = "Current School Identity Card"
            schoolIdRef = "SCH-CAP-$k"
        }
    }
    $capFail = Invoke-Api "POST" "/api/bookings" @{
        bookingType = "SCHOOL_GROUP"
        visitDate = $dayAfter
        timeSlot = "11:00 AM - 01:30 PM"
        contactName = "Coord Cap"
        contactMobile = "9876500002"
        schoolStudentCount = 10
        teacherAdultCount = 0
        schoolDetails = @{
            schoolName = "Cap Test School"
            schoolAddress = "10 Park Ave"
            schoolContact = "080-11112222"
            schoolEmail = "cap@school.edu"
            teacherName = "Coord Cap"
            teacherMobile = "9876500002"
            purposeOfVisit = "Science Tour"
        }
        students = $capStudents
    }
    Assert-True ($capFail.status -eq 409 -and $capFail.error.error -eq "Only 2 visitor spaces remain for this date.") "Capacity guard returns exact message: 'Only 2 visitor spaces remain for this date.'"

    # 6. Create valid School Group Visit on freshDate & verify privacy masking
    $grpRes = Invoke-Api "POST" "/api/bookings" @{
        bookingType = "SCHOOL_GROUP"
        visitDate = $freshDate
        timeSlot = "11:00 AM - 01:30 PM"
        contactName = "Sunita Rao"
        contactMobile = "9811122233"
        contactEmail = "sunita@sunrise.edu"
        schoolStudentCount = 2
        teacherAdultCount = 1
        schoolDetails = @{
            schoolName = "Sunrise Public School"
            schoolAddress = "15 Residency Rd"
            schoolContact = "080-99887766"
            schoolEmail = "info@sunrise.edu"
            teacherName = "Sunita Rao"
            teacherMobile = "9811122233"
            purposeOfVisit = "Robotics Workshop"
        }
        students = @(
            @{ fullName = "Neha Verma"; classGrade = "Grade 9"; schoolIdType = "Current School Identity Card"; schoolIdRef = "SUN-2026-0091" },
            @{ fullName = "Dev Joshi"; classGrade = "Grade 9"; schoolIdType = "School-Issued Student ID"; schoolIdRef = "SUN-2026-0092" }
        )
    }
    Assert-True ($grpRes.status -eq 200) "Valid School Group booking created"
    $createdId = $grpRes.data.booking.bookingId
    $createdQr = $grpRes.data.booking.qrToken
    Assert-True ($grpRes.data.booking.students[0].schoolIdMasked -eq "*********0091") "Public booking response masks student ID (*********0091)"
    Assert-True (-not $createdQr.Contains("0091")) "Group QR token does not contain student ID numbers"

    # 7. Admin Login, Verification Actions, and Coordinator Correction
    $admLogin = Invoke-Api "POST" "/api/auth/login" @{ username = "admin"; password = "admin123" }
    $admTok = $admLogin.data.token
    Assert-True (-not [string]::IsNullOrWhiteSpace($admTok)) "Admin authentication succeeds"

    $verList = Invoke-Api "GET" "/api/admin/verifications" $null $admTok
    Assert-True ($verList.status -eq 200 -and $verList.data.verifications.Count -ge 2) "Admin can view verification queue"

    $stu1Id = $grpRes.data.booking.students[0].studentId
    $stu2Id = $grpRes.data.booking.students[1].studentId
    $v1 = Invoke-Api "POST" "/api/admin/verifications/action" @{ bookingId = $createdId; studentId = $stu1Id; action = "VERIFY" } $admTok
    $v2 = Invoke-Api "POST" "/api/admin/verifications/action" @{ bookingId = $createdId; studentId = $stu2Id; action = "REQUEST CORRECTION"; note = "Unclear ID number" } $admTok
    Assert-True ($v1.data.verificationStatus -eq "VERIFIED" -and $v2.data.verificationStatus -eq "REJECTED") "Admin VERIFY and REQUEST CORRECTION actions update student statuses"
    Assert-True ($v2.data.pricing.schoolStudentAmount -eq 0 -and $v2.data.pricing.totalAmount -eq 0) "Unverified student is NOT auto-charged ₹10 before correction"

    # Coordinator corrects student 2
    $corr = Invoke-Api "PUT" "/api/bookings/$createdId/correct" @{
        studentId = $stu2Id
        schoolIdType = "School-Issued Student ID"
        schoolIdRef = "SUN-2026-0092-FIXED"
    }
    Assert-True ($corr.status -eq 200 -and $corr.data.booking.students[1].verificationStatus -eq "PENDING VERIFICATION") "Coordinator correction resets student to PENDING VERIFICATION"

    # 8. Staff Gate Scan & Check-In / Check-Out (Privacy check)
    $staffLogin = Invoke-Api "POST" "/api/auth/login" @{ username = "staff"; password = "staff123" }
    $staffTok = $staffLogin.data.token
    $scan = Invoke-Api "GET" "/api/gate/scan?token=$createdQr" $null $staffTok
    Assert-True ($scan.status -eq 200 -and $scan.data.schoolName -eq "Sunrise Public School" -and $scan.data.numberOfStudents -eq 2) "Staff Gate scan returns school summary"
    $scanJson = $scan.data | ConvertTo-Json -Depth 5
    Assert-True (-not $scanJson.Contains("0091") -and -not $scanJson.Contains("0092")) "Staff Gate scan strictly hides student ID numbers"

    $ci = Invoke-Api "POST" "/api/gate/checkin" @{ bookingId = $createdId; action = "GROUP CHECKED IN" } $staffTok
    Assert-True ($ci.data.checkInStatus -eq "GROUP CHECKED IN") "Staff can mark GROUP CHECKED IN"
    $co = Invoke-Api "POST" "/api/gate/checkin" @{ bookingId = $createdId; action = "GROUP CHECKED OUT" } $staffTok
    Assert-True ($co.data.checkInStatus -eq "GROUP CHECKED OUT") "Staff can mark GROUP CHECKED OUT"

    # 9. Admin Settings Configurability & Special Capacity Approval
    $upd = Invoke-Api "PUT" "/api/admin/settings" @{
        generalFreeQuotaPerDay = 50
        generalPriceAfterQuota = 25
        teacherPricingMode = "exempt_free"
        allowSchoolGroupExtraCapacity = $true
        schoolGroupExtraCapacityLimit = 20
    } $admTok
    Assert-True ($upd.status -eq 200 -and $upd.data.settings.generalPriceAfterQuota -eq 25) "Admin settings updated dynamically"

    $qDynamic = Invoke-Api "POST" "/api/quote" @{ visitDate = (Get-Date).AddDays(15).ToString("yyyy-MM-dd"); generalCount = 54; schoolStudentCount = 10; teacherAdultCount = 2 }
    Assert-True ($qDynamic.data.generalFreeCount -eq 50 -and $qDynamic.data.generalPaidCount -eq 4 -and $qDynamic.data.totalAmount -eq 100) "Dynamic pricing uses updated quota (50), rate (25), and teacher exemption (0)"

    # Request special capacity on Day+2 (298/300 occupied, request 10 school students with requestSpecialCapacity=true)
    $spReq = Invoke-Api "POST" "/api/bookings" @{
        bookingType = "SCHOOL_GROUP"
        visitDate = $dayAfter
        timeSlot = "02:00 PM - 04:00 PM"
        contactName = "Special Coord"
        contactMobile = "9876500009"
        schoolStudentCount = 10
        teacherAdultCount = 0
        requestSpecialCapacity = $true
        schoolDetails = @{
            schoolName = "Special Cap School"
            schoolAddress = "1 Hill Rd"
            schoolContact = "080-55556666"
            schoolEmail = "sp@school.edu"
            teacherName = "Special Coord"
            teacherMobile = "9876500009"
            purposeOfVisit = "Special Visit"
        }
        students = $capStudents
    }
    Assert-True ($spReq.status -eq 200 -and $spReq.data.booking.approvalStatus -eq "PENDING_SPECIAL_CAPACITY") "School group special capacity request enters PENDING_SPECIAL_CAPACITY without auto-confirming"

    $spApprove = Invoke-Api "POST" "/api/admin/groups/action" @{
        bookingId = $spReq.data.booking.bookingId
        action = "APPROVE"
        grantSpecialCapacity = $true
    } $admTok
    Assert-True ($spApprove.status -eq 200 -and $spApprove.data.booking.specialCapacityApproved -eq $true -and $spApprove.data.booking.extraSpacesApproved -eq 8) "Admin approves special capacity (+8 extra spaces)"

    # 10. Admin Credential Change
    $credRes = Invoke-Api "PUT" "/api/admin/credentials" @{ role = "admin"; username = "hal_admin"; password = "StrongPassword123" } $admTok
    Assert-True ($credRes.status -eq 200 -and $credRes.data.ok -eq $true) "Admin credentials updated via API"
    $oldLogin = Invoke-Api "POST" "/api/auth/login" @{ username = "admin"; password = "admin123" }
    Assert-True ($oldLogin.status -eq 401) "Old default admin credentials rejected after change"
    $newLogin = Invoke-Api "POST" "/api/auth/login" @{ username = "hal_admin"; password = "StrongPassword123" }
    Assert-True ($newLogin.status -eq 200 -and -not [string]::IsNullOrWhiteSpace($newLogin.data.token)) "New admin credentials accepted"

    Write-Host ""
    Write-Host "Test Summary: $passed passed, $failed failed." -ForegroundColor $(if ($failed -eq 0) { "Green" } else { "Red" })
    if ($failed -gt 0) { exit 1 }
}
finally {
    try {
        if ($psServer) { $psServer.Stop(); $psServer.Dispose() }
        if ($rs) { $rs.Close(); $rs.Dispose() }
    } catch {}
    if (Test-Path $TempDataDir) {
        Remove-Item $TempDataDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

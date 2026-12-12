# HAL IISc Challakere Campus — Visitor Booking & School Free-Entry System

A zero-dependency full-stack web application built with a native Windows PowerShell HTTP/REST backend (`server.ps1`), JSON persistence (`data/db.json`), and a responsive HTML/CSS/JavaScript frontend (`public/`).

## Quick Start

Double-click `start.bat` or run in PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\server.ps1 -Port 3090
```

Then open **http://localhost:3090** in your browser.

## Demo Accounts

- **Administrator**: `admin` / `admin123` (School Student Verification, Group Approvals, Capacity Monitor, Admin Settings, Privacy Purge)
- **Entry Gate Staff**: `staff` / `staff123` (QR Pass Scanner, `GROUP CHECKED IN` / `GROUP CHECKED OUT`)

## Implemented Features

1. **Visitor Categories & School Free-Entry Pricing**
   - Categories: `General Visitor`, `School Student`, `College/University Student`, `Other`, plus dedicated **School Group Visit**.
   - Configurable daily general free quota (default: first `100` general visitors FREE, `101+` at `₹10/person`).
   - Verified school students always enter **FREE (`₹0`)**, completely separate from the daily general free quota.
2. **School Student Verification & Privacy**
   - Collects student full name, DOB/age, school name, school location, class/grade, school ID type, school ID/reference, accompanying adult details, and school ID proof.
   - Explicitly blocks Aadhaar and other government IDs from being used as school student proof.
   - Verification statuses: `PENDING VERIFICATION`, `VERIFIED`, `REJECTED`, `EXPIRED`.
   - Unverified/rejected students are never auto-charged without giving the coordinator an opportunity to correct and resubmit via **My Booking & QR**.
   - Student ID numbers are masked in public views, restricted to authorized admins, omitted from QR codes, and covered by a configurable retention purge.
3. **Physical Campus Capacity vs Pricing Quota**
   - Strictly enforces configurable physical campus capacity (default `300`/day) even when school students are exempt from pricing.
   - Displays exact remaining capacity warnings (`"Only X visitor spaces remain for this date."`) and supports optional admin special-capacity approval for school groups.
4. **School Group QR & Gate Check-In**
   - Generates real scannable SVG QR codes for the group (and optional individual student QR passes) containing only opaque non-sensitive tokens.
   - Gate staff view shows School Name, Teacher/Coordinator, Number of Students, Number of Adults, Visit Date, Time Slot, Verification Status, and Check-in Status (`GROUP CHECKED IN` / `GROUP CHECKED OUT`).
5. **Configurable Admin Settings**
   - All quotas, prices, capacities, teacher pricing rules, group limits, CSV upload permissions, and retention days are configurable in Admin Settings.

## Running Automated Tests

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\api_tests.ps1
```

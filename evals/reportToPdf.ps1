# Turns the HELIX raw report into a PDF the way a client does it: Microsoft Excel, "Save as PDF",
# a right-to-left Hebrew sheet. Run after `node evals/writeRawReports.ts`, on Windows with Excel:
#
#   powershell -ExecutionPolicy Bypass -File evals/reportToPdf.ps1
#
# Writes data/reconciliation/raw/helix-expense-report-2026-11.pdf and removes the .xlsx it came
# from, so the company has one report (the PDF). The PDF is committed: no Excel is needed to run
# the tests or the evals.
$ErrorActionPreference = "Stop"
$raw = Join-Path $PSScriptRoot "..\data\reconciliation\raw"
$xlsx = (Resolve-Path (Join-Path $raw "helix-expense-report-2026-11.xlsx")).Path
$pdf = Join-Path (Resolve-Path $raw).Path "helix-expense-report-2026-11.pdf"
# Excel exports from a temp folder: from a path with Hebrew letters it laid the page out wrongly
$work = Join-Path $env:TEMP ("helix-pdf-" + [guid]::NewGuid())
New-Item -ItemType Directory $work | Out-Null
$src = Join-Path $work "report.xlsx"
$out = Join-Path $work "report.pdf"
Copy-Item $xlsx $src
$excel = New-Object -ComObject Excel.Application
$excel.DisplayAlerts = $false
try {
  $wb = $excel.Workbooks.Open($src)
  $ws = $wb.Worksheets.Item(1)
  $ws.DisplayRightToLeft = $true
  $widths = @(16, 22, 12, 10, 34, 12)
  for ($i = 0; $i -lt $widths.Count; $i++) { $ws.Columns.Item($i + 1).ColumnWidth = $widths[$i] }
  $ws.Rows.Item(1).Font.Bold = $true
  $ws.PageSetup.Orientation = 2 # landscape
  $ws.PageSetup.Zoom = 100
  $wb.ExportAsFixedFormat(0, $out) # 0 = PDF
  $wb.Close($false)
} finally {
  $excel.Quit()
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
}
Copy-Item $out $pdf -Force
Remove-Item -Recurse -Force $work
Remove-Item $xlsx
Write-Output "helix-expense-report-2026-11.pdf  $((Get-Item $pdf).Length) bytes"

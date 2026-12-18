<#
.SYNOPSIS
    Extracts authoritative Nuclear Option mission, objective, and outcome JSON schemas
    directly from Assembly-CSharp.dll via .NET reflection (no game launch required).

.PARAMETER GameDir
    Path to the Nuclear Option Steam installation directory.

.PARAMETER OutDir
    Directory where versioned JSON schema files will be written.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\tools\extract-game-schema.ps1
#>
param(
    [string]$GameDir = 'e:\SteamLibrary\steamapps\common\Nuclear Option',
    [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'schemas')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$managedDir = Join-Path $GameDir 'NuclearOption_Data\Managed'
$asmPath = Join-Path $managedDir 'Assembly-CSharp.dll'
$buildHashPath = Join-Path $GameDir 'build-hash.txt'

if (-not (Test-Path -LiteralPath $asmPath)) {
    throw "Assembly-CSharp.dll not found at: $asmPath"
}

$buildHash = if (Test-Path -LiteralPath $buildHashPath) {
    (Get-Content -LiteralPath $buildHashPath -Raw).Trim()
} else {
    'unknown'
}

# Resolve dependent Unity / Mirage / Newtonsoft DLLs in reflection-only context
[AppDomain]::CurrentDomain.add_ReflectionOnlyAssemblyResolve({
    param($s, $e)
    $shortName = (New-Object System.Reflection.AssemblyName($e.Name)).Name + '.dll'
    $candidate = Join-Path $managedDir $shortName
    if (Test-Path -LiteralPath $candidate) {
        return [System.Reflection.Assembly]::ReflectionOnlyLoadFrom($candidate)
    }
    return [System.Reflection.Assembly]::ReflectionOnlyLoad($e.Name)
})

$asm = [System.Reflection.Assembly]::ReflectionOnlyLoadFrom($asmPath)
try {
    $allTypes = $asm.GetTypes()
} catch [System.Reflection.ReflectionTypeLoadException] {
    $allTypes = $_.Exception.Types | Where-Object { $_ -ne $null }
}

$typeByFullName = @{}
foreach ($t in $allTypes) {
    if ($t.FullName) { $typeByFullName[$t.FullName] = $t }
}

# Helper: inspect custom attributes safely in reflection-only context
function Get-AttrNames([System.Reflection.MemberInfo]$member) {
    $names = @()
    foreach ($a in $member.GetCustomAttributesData()) {
        $names += $a.AttributeType.Name
    }
    return $names
}

function Get-JsonPropertyName([System.Reflection.FieldInfo]$field) {
    foreach ($a in $field.GetCustomAttributesData()) {
        if ($a.AttributeType.Name -eq 'JsonPropertyAttribute') {
            if ($a.ConstructorArguments.Count -gt 0 -and $a.ConstructorArguments[0].Value) {
                return [string]$a.ConstructorArguments[0].Value
            }
            foreach ($na in $a.NamedArguments) {
                if ($na.MemberName -eq 'PropertyName' -and $na.TypedValue.Value) {
                    return [string]$na.TypedValue.Value
                }
            }
        }
    }
    return $null
}

function Test-FieldSerialized([System.Reflection.FieldInfo]$field) {
    if ($field.IsStatic -or $field.IsLiteral) { return $false }
    if ($field.Name -match '^<.*>k__BackingField$') { return $false }
    $attrs = @(Get-AttrNames $field)
    if ($attrs -contains 'NonSerializedAttribute' -or $attrs -contains 'JsonIgnoreAttribute') {
        return $false
    }
    if ($field.IsPublic) { return $true }
    if ($attrs -contains 'SerializeField' -or $attrs -contains 'JsonPropertyAttribute') {
        return $true
    }
    return $false
}

function Get-EnumMap([Type]$enumType) {
    $map = [ordered]@{}
    $fields = $enumType.GetFields([System.Reflection.BindingFlags]'Public,Static')
    foreach ($f in $fields) {
        $map[$f.Name] = $f.GetRawConstantValue()
    }
    return $map
}

function Format-TypeName([Type]$t) {
    if (-not $t) { return 'unknown' }
    if ($t.IsArray) {
        return (Format-TypeName $t.GetElementType()) + '[]'
    }
    if ($t.IsGenericType) {
        $base = $t.Name -replace '`\d+$', ''
        $args = ($t.GetGenericArguments() | ForEach-Object { Format-TypeName $_ }) -join ', '
        return "$base<$args>"
    }
    return $t.Name
}

# Track referenced custom types and enums per extraction scope
function New-SchemaCollector {
    return @{
        Types = [ordered]@{}
        Enums = [ordered]@{}
        Visited = New-Object 'System.Collections.Generic.HashSet[string]'
    }
}

function Is-CorePrimitiveOrUnity([Type]$t) {
    if ($t.IsPrimitive -or $t.FullName -in @(
        'System.String', 'System.Decimal', 'System.DateTime', 'System.Guid', 'System.Object'
    )) { return $true }
    if ($t.Namespace -match '^System(\.|$)' -and -not $t.IsEnum) { return $true }
    if ($t.Namespace -match '^UnityEngine(\.|$)' -and $t.Name -notin @('Vector3', 'Vector2', 'Quaternion', 'Color')) {
        return $true
    }
    return $false
}

function Describe-FieldType([Type]$t, $collector) {
    if ($t.IsArray) {
        $elem = $t.GetElementType()
        return [ordered]@{
            kind = 'array'
            type = Format-TypeName $t
            item = Describe-FieldType $elem $collector
        }
    }

    if ($t.IsGenericType) {
        $genDef = $t.GetGenericTypeDefinition().FullName
        $genArgs = $t.GetGenericArguments()

        if ($genDef -eq 'System.Collections.Generic.List`1') {
            return [ordered]@{
                kind = 'array'
                type = Format-TypeName $t
                item = Describe-FieldType $genArgs[0] $collector
            }
        }
        if ($genDef -eq 'System.Nullable`1') {
            $inner = Describe-FieldType $genArgs[0] $collector
            $inner['nullable'] = $true
            return $inner
        }
        if ($genDef -eq 'NuclearOption.SavedMission.Override`1') {
            return [ordered]@{
                kind = 'override'
                type = Format-TypeName $t
                fields = [ordered]@{
                    IsOverride = [ordered]@{ kind = 'primitive'; type = 'Boolean' }
                    Value = Describe-FieldType $genArgs[0] $collector
                }
            }
        }
        if ($genDef -eq 'System.Collections.Generic.Dictionary`2') {
            return [ordered]@{
                kind = 'dictionary'
                type = Format-TypeName $t
                key = Describe-FieldType $genArgs[0] $collector
                value = Describe-FieldType $genArgs[1] $collector
            }
        }
    }

    if ($t.IsEnum) {
        $enumKey = $t.FullName
        if (-not $collector.Enums.Contains($enumKey)) {
            $collector.Enums[$enumKey] = [ordered]@{
                name = $t.Name
                fullName = $t.FullName
                values = Get-EnumMap $t
            }
        }
        return [ordered]@{
            kind = 'enum'
            type = $t.Name
            ref = $t.FullName
        }
    }

    if ($t.Name -in @('Vector3', 'Vector2', 'Quaternion', 'Color') -and $t.Namespace -eq 'UnityEngine') {
        $vecFields = switch ($t.Name) {
            'Vector2'    { @('x', 'y') }
            'Vector3'    { @('x', 'y', 'z') }
            'Quaternion' { @('x', 'y', 'z', 'w') }
            'Color'      { @('r', 'g', 'b', 'a') }
        }
        return [ordered]@{
            kind = 'unity_struct'
            type = $t.Name
            fields = $vecFields
        }
    }

    if (Is-CorePrimitiveOrUnity $t) {
        return [ordered]@{
            kind = 'primitive'
            type = $t.Name
        }
    }

    # Custom class or struct from Assembly-CSharp (or related game assembly)
    Collect-TypeDefinition $t $collector
    return [ordered]@{
        kind = 'object'
        type = $t.Name
        ref = $t.FullName
    }
}

function Get-SerializedFields([Type]$t, $collector) {
    # Walk inheritance chain base -> derived
    $chain = New-Object 'System.Collections.Generic.List[Type]'
    $cur = $t
    while ($cur -and $cur.FullName -notin @('System.Object', 'System.ValueType')) {
        $chain.Add($cur)
        $cur = $cur.BaseType
    }
    $chain.Reverse()

    $fieldsOut = @()
    $flags = [System.Reflection.BindingFlags]'Public,NonPublic,Instance,DeclaredOnly'

    foreach ($cls in $chain) {
        foreach ($f in $cls.GetFields($flags)) {
            if (-not (Test-FieldSerialized $f)) { continue }
            $jsonName = Get-JsonPropertyName $f
            $effectiveName = if ($jsonName) { $jsonName } else { $f.Name }
            $fieldsOut += [ordered]@{
                name = $effectiveName
                csharpName = $f.Name
                declaredIn = $cls.Name
                typeInfo = Describe-FieldType $f.FieldType $collector
            }
        }
    }
    return $fieldsOut
}

function Collect-TypeDefinition([Type]$t, $collector) {
    if (-not $t -or -not $t.FullName) { return }
    if ($t.IsEnum -or (Is-CorePrimitiveOrUnity $t)) { return }
    if ($collector.Visited.Contains($t.FullName)) { return }
    [void]$collector.Visited.Add($t.FullName)

    $baseName = if ($t.BaseType -and $t.BaseType.FullName -notin @('System.Object', 'System.ValueType')) {
        $t.BaseType.FullName
    } else {
        $null
    }

    $fields = @(Get-SerializedFields $t $collector)
    $collector.Types[$t.FullName] = [ordered]@{
        name = $t.Name
        fullName = $t.FullName
        isAbstract = $t.IsAbstract
        isValueType = $t.IsValueType
        baseType = $baseName
        fields = $fields
    }
}

# Build ObjectiveType & OutcomeType mappings
$objectiveTypeEnum = $typeByFullName['NuclearOption.SavedMission.ObjectiveType']
$outcomeTypeEnum = $typeByFullName['NuclearOption.SavedMission.OutcomeType']
$objectiveEnumMap = Get-EnumMap $objectiveTypeEnum
$outcomeEnumMap = Get-EnumMap $outcomeTypeEnum

# Known class-to-enum mappings (verified from ObjectiveType / OutcomeType enums & subclasses)
$objectiveClassToType = @{
    'NoSavedObjective'                     = 'None'
    'DestroyUnitSavedObjective'            = 'DestroyUnits'
    'ReachUnitsSavedObjective'             = 'ReachUnits'
    'ReachWaypointsSavedObjective'         = 'ReachWaypoints'
    'WaitTimeSavedObjective'               = 'WaitSeconds'
    'CaptureAirbaseSavedObjective'         = 'CaptureAirbase'
    'DialogueBoxSavedObjective'            = 'DialogueBox'
    'CompleteOtherObjectiveSavedObjective' = 'CompleteOtherObjective'
    'SpotUnitSavedObjective'               = 'SpotUnit'
    'CrashAircraftSavedObjective'          = 'CrashAircraft'
    'SuccessfulSortieSavedObjective'       = 'SuccessfulSortie'
    'FactionScoreSavedObjective'           = 'FactionScore'
}

$outcomeClassToType = @{
    'NoSavedOutcome'                = 'None'
    'StartObjectiveSavedOutcome'    = 'StartObjective'
    'CompleteObjectiveSavedOutcome' = 'StopOrCompleteObjective'
    'ShowMessageSavedOutcome'       = 'ShowMessage'
    'GiveScoreSavedOutcome'         = 'GiveScore'
    'SpawnUnitSavedOutcome'         = 'SpawnUnit'
    'RemoveUnitSavedOutcome'        = 'RemoveUnit'
    'RevealUnitSavedOutcome'        = 'RevealUnit'
    'EndGameSavedOutcome'           = 'EndGame'
    'ModifyAirbaseSavedOutcome'     = 'ModifyAirbase'
    'ModifyEnvironmentSavedOutcome' = 'ModifyEnvironment'
    'ModifyFactionSavedOutcome'     = 'ModifyFaction'
    'ModifyUnitSavedOutcome'        = 'ModifyUnit'
    'ModifyFactorySavedOutcome'     = 'ModifyFactory'
    'ModifyUnitGroupSavedOutcome'   = $null
    'RestrictionSavedOutcome'       = $null
}

# 1. Extract Objectives Schema
$objCollector = New-SchemaCollector
$savedObjectiveBase = $typeByFullName['NuclearOption.SavedMission.SavedObjective']
$objectiveSubclasses = $allTypes | Where-Object {
    $_.BaseType -and $_.BaseType.FullName -eq 'NuclearOption.SavedMission.SavedObjective' -and -not $_.IsAbstract
} | Sort-Object Name

$objectivesList = [ordered]@{}
foreach ($sub in $objectiveSubclasses) {
    $typeKey = if ($objectiveClassToType.ContainsKey($sub.Name)) { $objectiveClassToType[$sub.Name] } else { $null }
    $enumVal = if ($typeKey -and $objectiveEnumMap.Contains($typeKey)) { $objectiveEnumMap[$typeKey] } else { $null }
    $key = if ($typeKey) { $typeKey } else { $sub.Name }
    $objectivesList[$key] = [ordered]@{
        discriminator = $typeKey
        enumValue = $enumVal
        className = $sub.Name
        fullName = $sub.FullName
        fields = @(Get-SerializedFields $sub $objCollector)
    }
}

$objectivesSchema = [ordered]@{
    schemaVersion = 1
    gameBuildHash = $buildHash
    jsonVersion = 6
    discriminatorField = 'Type'
    converter = 'NuclearOption.SavedMission.NewtonsoftHelper+SavedObjectiveJsonConverter'
    enumValues = $objectiveEnumMap
    baseClass = [ordered]@{
        fullName = $savedObjectiveBase.FullName
        fields = @(Get-SerializedFields $savedObjectiveBase $objCollector)
    }
    objectives = $objectivesList
    referencedTypes = $objCollector.Types
    referencedEnums = $objCollector.Enums
}

# 2. Extract Outcomes Schema
$outCollector = New-SchemaCollector
$savedOutcomeBase = $typeByFullName['NuclearOption.SavedMission.SavedOutcome']
$outcomeSubclasses = $allTypes | Where-Object {
    $_.BaseType -and $_.BaseType.FullName -eq 'NuclearOption.SavedMission.SavedOutcome' -and -not $_.IsAbstract
} | Sort-Object Name

$outcomesList = [ordered]@{}
foreach ($sub in $outcomeSubclasses) {
    $typeKey = if ($outcomeClassToType.ContainsKey($sub.Name)) { $outcomeClassToType[$sub.Name] } else { $null }
    $enumVal = if ($typeKey -and $outcomeEnumMap.Contains($typeKey)) { $outcomeEnumMap[$typeKey] } else { $null }
    $key = if ($typeKey) { $typeKey } else { $sub.Name }
    $outcomesList[$key] = [ordered]@{
        discriminator = $typeKey
        enumValue = $enumVal
        inOutcomeTypeEnum = ($null -ne $typeKey)
        className = $sub.Name
        fullName = $sub.FullName
        fields = @(Get-SerializedFields $sub $outCollector)
    }
}

$outcomesSchema = [ordered]@{
    schemaVersion = 1
    gameBuildHash = $buildHash
    jsonVersion = 6
    discriminatorField = 'Type'
    converter = 'NuclearOption.SavedMission.NewtonsoftHelper+SavedOutcomeJsonConverter'
    enumValues = $outcomeEnumMap
    baseClass = [ordered]@{
        fullName = $savedOutcomeBase.FullName
        fields = @(Get-SerializedFields $savedOutcomeBase $outCollector)
    }
    outcomes = $outcomesList
    referencedTypes = $outCollector.Types
    referencedEnums = $outCollector.Enums
}

# 3. Extract Root Mission & Saved Entities Schema
$missionCollector = New-SchemaCollector
$missionType = $typeByFullName['NuclearOption.SavedMission.Mission']
$missionRootFields = @(Get-SerializedFields $missionType $missionCollector)

# Also ensure polymorphic SavedMount subclasses are explicitly included
$mountSubclasses = $allTypes | Where-Object {
    $_.BaseType -and $_.BaseType.FullName -eq 'NuclearOption.SavedMission.SavedMount' -and -not $_.IsAbstract
} | Sort-Object Name
foreach ($ms in $mountSubclasses) {
    Collect-TypeDefinition $ms $missionCollector
}

$missionSchema = [ordered]@{
    schemaVersion = 1
    gameBuildHash = $buildHash
    jsonVersion = 6
    rootType = $missionType.FullName
    polymorphicConverters = @(
        'NuclearOption.SavedMission.NewtonsoftHelper+SavedObjectiveJsonConverter',
        'NuclearOption.SavedMission.NewtonsoftHelper+SavedOutcomeJsonConverter',
        'NuclearOption.SavedMission.NewtonsoftHelper+SavedMountJsonConverter'
    )
    rootFields = $missionRootFields
    referencedTypes = $missionCollector.Types
    referencedEnums = $missionCollector.Enums
}

# 4. Write output files
if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

$metadata = [ordered]@{
    extractedAt = (Get-Date).ToString('o')
    gameBuildHash = $buildHash
    jsonVersion = 6
    assemblyPath = $asmPath
    counts = [ordered]@{
        objectiveTypes = $objectivesList.Count
        outcomeTypes = $outcomesList.Count
        outcomeTypesInEnum = ($outcomesList.Values | Where-Object { $_.inOutcomeTypeEnum }).Count
        missionRootFields = $missionRootFields.Count
        missionReferencedTypes = $missionCollector.Types.Count
        missionReferencedEnums = $missionCollector.Enums.Count
    }
    files = @('mission-schema.json', 'objectives-schema.json', 'outcomes-schema.json')
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $OutDir 'objectives-schema.json'), ($objectivesSchema | ConvertTo-Json -Depth 15), $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $OutDir 'outcomes-schema.json'), ($outcomesSchema | ConvertTo-Json -Depth 15), $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $OutDir 'mission-schema.json'), ($missionSchema | ConvertTo-Json -Depth 15), $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $OutDir 'metadata.json'), ($metadata | ConvertTo-Json -Depth 10), $utf8NoBom)

Write-Output "Schema extraction complete!"
Write-Output ("  Build Hash:         " + $buildHash)
Write-Output ("  Output Directory:   " + $OutDir)
Write-Output ("  Objectives:         " + $objectivesList.Count)
Write-Output ("  Outcomes:           " + $outcomesList.Count + " (" + $metadata.counts.outcomeTypesInEnum + " in OutcomeType enum)")
Write-Output ("  Mission RootFields: " + $missionRootFields.Count)
Write-Output ("  Referenced Types:   " + $missionCollector.Types.Count)
Write-Output ("  Referenced Enums:   " + $missionCollector.Enums.Count)

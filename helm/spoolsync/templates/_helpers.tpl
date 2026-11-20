{{/*
Expand the name of the chart.
*/}}
{{- define "spoolsync.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "spoolsync.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "spoolsync.labels" -}}
helm.sh/chart: {{ include "spoolsync.name" . }}-{{ .Chart.Version | replace "+" "_" }}
{{ include "spoolsync.selectorLabels" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "spoolsync.selectorLabels" -}}
app.kubernetes.io/name: {{ include "spoolsync.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

/**
 * The 75 Project — JSON Paste Modal
 * Supports copy-and-paste v2 time-based and legacy v1 period-number JSON extraction,
 * plus Merge vs Full Replacement mode and user-chosen effective date.
 */

import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Modal,
  StyleSheet,
  ScrollView,
  Alert,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as Clipboard from 'expo-clipboard';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';
import { formatDate, formatDateDisplay, parseDate } from '@/utils/dateHelpers';
import type { ImportMode } from '@/services/timetableImport';

export const LLM_PROMPT = `You are extracting a weekly class timetable from an image.
Return ONLY valid JSON, no markdown, no commentary, in this schema (every day marked "classes" in "days" MUST have at least 1 entry in "schedule"):

{
  "version": 2,
  "days": [
    { "day": "Monday", "status": "classes" },
    { "day": "Tuesday", "status": "free" },
    { "day": "Wednesday", "status": "free" },
    { "day": "Thursday", "status": "free" },
    { "day": "Friday", "status": "free" },
    { "day": "Saturday", "status": "free" }
  ],
  "schedule": [
    {
      "day": "Monday",
      "subject_raw": "exactly as written on the timetable",
      "is_lab": false,
      "start_time": "09:00",
      "end_time": "10:00"
    }
  ]
}

Rules:
- Replace "free" with "classes" for any weekday that has classes, and include ALL visible classes for that weekday in "schedule".
- Never mark a day "classes" without including its rows in "schedule", and never mark a day "free" if it has rows in "schedule". Mark cropped/blurry/missing weekdays as "unreadable".
- Use 24-hour HH:MM clock times visible in the timetable.
- Set "is_lab" to true if the session is a lab/practical. Keep a continuous multi-hour lab as ONE row with its full start_time and end_time.
- Keep original subject text/abbreviations verbatim; never invent subjects or guess illegible cells (use "???" only when unreadable, or omit free periods).`;

export interface PlannedImportSubmit {
  jsonText: string;
  mode: ImportMode;
  effectiveFrom: string | null;
  supersedeFuture: boolean;
}

interface JsonPasteModalProps {
  visible: boolean;
  onClose: () => void;
  onImport: (jsonString: string) => void;
  allowReplace?: boolean;
  semesterStart?: string;
  semesterEnd?: string;
  laterPlannedCount?: number;
  onImportPlanned?: (payload: PlannedImportSubmit) => void;
}

export function JsonPasteModal({
  visible,
  onClose,
  onImport,
  allowReplace = false,
  semesterStart,
  semesterEnd,
  laterPlannedCount = 0,
  onImportPlanned,
}: JsonPasteModalProps) {
  const insets = useSafeAreaInsets();
  const [jsonText, setJsonText] = useState('');
  const [promptCopied, setPromptCopied] = useState(false);
  const [mode, setMode] = useState<ImportMode>('merge');
  const [effectiveDate, setEffectiveDate] = useState<string>(() => formatDate(new Date()));
  const [useWholeSemester, setUseWholeSemester] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [supersedeFuture, setSupersedeFuture] = useState(false);

  const handleCopyPrompt = async () => {
    await Clipboard.setStringAsync(LLM_PROMPT);
    setPromptCopied(true);
    setTimeout(() => setPromptCopied(false), 2000);
  };

  const handleImport = () => {
    if (!jsonText.trim()) {
      Alert.alert('Empty Input', 'Please paste the JSON from your AI tool first.');
      return;
    }

    if (onImportPlanned) {
      const targetEffectiveFrom = useWholeSemester ? null : effectiveDate;
      if (mode === 'replace') {
        const scopeLabel = useWholeSemester
          ? 'Whole Semester'
          : `from ${effectiveDate} onward`;
        Alert.alert(
          'Confirm Full Replacement Scope',
          `Replacing the entire timetable (${scopeLabel}) will retire omitted weekly classes in that range, even if they do not overlap incoming classes. Continue to preview?`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Review Plan',
              onPress: () =>
                onImportPlanned({
                  jsonText,
                  mode,
                  effectiveFrom: targetEffectiveFrom,
                  supersedeFuture,
                }),
            },
          ]
        );
        return;
      }

      onImportPlanned({
        jsonText,
        mode,
        effectiveFrom: targetEffectiveFrom,
        supersedeFuture,
      });
      return;
    }

    onImport(jsonText);
  };

  const parsedEffective = (() => {
    const d = parseDate(effectiveDate);
    return isNaN(d.getTime()) ? new Date() : d;
  })();

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.container}>
        <View
          style={[
            styles.header,
            Platform.OS !== 'ios' && { paddingTop: Math.max(insets.top, Spacing['2xl']) },
          ]}
        >
          <Text style={styles.title}>AI Timetable Import</Text>
          <TouchableOpacity onPress={onClose} style={styles.closeButton}>
            <Ionicons name="close" size={24} color={Colors.dark.text} />
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false}>
          {allowReplace && (
            <View style={styles.step}>
              <Text style={styles.stepLabel}>IMPORT MODE</Text>
              <View style={styles.modeRow}>
                <TouchableOpacity
                  style={[styles.modeBtn, mode === 'merge' && styles.modeBtnActive]}
                  onPress={() => setMode('merge')}
                >
                  <Text style={[styles.modeBtnTitle, mode === 'merge' && styles.modeBtnTitleActive]}>
                    Merge
                  </Text>
                  <Text style={styles.modeBtnSub}>Keep non-overlapping classes</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modeBtn, mode === 'replace' && styles.modeBtnActive]}
                  onPress={() => setMode('replace')}
                >
                  <Text style={[styles.modeBtnTitle, mode === 'replace' && styles.modeBtnTitleActive]}>
                    Replace All
                  </Text>
                  <Text style={styles.modeBtnSub}>Retire omitted weekly classes</Text>
                </TouchableOpacity>
              </View>

              {mode === 'replace' && (
                <View style={styles.warningNote}>
                  <Ionicons name="information-circle-outline" size={16} color={Colors.warning} />
                  <Text style={styles.warningNoteText}>
                    Full replacement retires omitted classes from your chosen date onward, even when they do not overlap incoming times.
                  </Text>
                </View>
              )}

              <View style={styles.dateHeader}>
                <Text style={styles.stepLabel}>FIRST EFFECTIVE DATE</Text>
                <TouchableOpacity
                  style={styles.wholeSemBtn}
                  onPress={() => setUseWholeSemester((v) => !v)}
                >
                  <Ionicons
                    name={useWholeSemester ? 'checkbox' : 'square-outline'}
                    size={16}
                    color={useWholeSemester ? Colors.brand : Colors.dark.textMuted}
                  />
                  <Text style={styles.wholeSemText}>Whole Semester</Text>
                </TouchableOpacity>
              </View>

              {!useWholeSemester && (
                <TouchableOpacity
                  style={styles.dateBtn}
                  onPress={() => setShowDatePicker(true)}
                >
                  <Ionicons name="calendar-outline" size={16} color={Colors.brand} />
                  <Text style={styles.dateBtnText}>
                    Effective from {formatDateDisplay(parsedEffective)} ({effectiveDate})
                  </Text>
                </TouchableOpacity>
              )}

              {(semesterStart || semesterEnd) && (
                <Text style={styles.metaText}>
                  Semester window: {semesterStart || 'Unset'} → {semesterEnd || 'Open-ended'}
                </Text>
              )}

              {laterPlannedCount > 0 && (
                <TouchableOpacity
                  style={styles.supersedeRow}
                  onPress={() => setSupersedeFuture((v) => !v)}
                >
                  <Ionicons
                    name={supersedeFuture ? 'checkbox' : 'square-outline'}
                    size={16}
                    color={supersedeFuture ? Colors.warning : Colors.dark.textMuted}
                  />
                  <Text style={styles.supersedeText}>
                    Supersede {laterPlannedCount} later planned change(s)
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          <View style={styles.step}>
            <Text style={styles.stepLabel}>STEP 1</Text>
            <Text style={styles.stepTitle}>Copy the extraction prompt</Text>
            <Text style={styles.stepDesc}>
              Paste this prompt + your timetable image into your chosen AI tool. Your chosen effective date above always stays in your control.
            </Text>
            <TouchableOpacity style={styles.copyButton} onPress={handleCopyPrompt}>
              <Ionicons
                name={promptCopied ? 'checkmark' : 'copy-outline'}
                size={18}
                color={promptCopied ? Colors.success : Colors.brand}
              />
              <Text style={[styles.copyText, promptCopied && { color: Colors.success }]}>
                {promptCopied ? 'Prompt Copied!' : 'Copy Extraction Prompt'}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.step}>
            <Text style={styles.stepLabel}>STEP 2</Text>
            <Text style={styles.stepTitle}>Paste the JSON output</Text>
            <TextInput
              style={styles.jsonInput}
              multiline
              numberOfLines={10}
              placeholder='Paste JSON here (v2 { "version": 2, "days": [...], "schedule": [...] } or legacy { "slots": [...] })'
              placeholderTextColor={Colors.dark.textMuted}
              value={jsonText}
              onChangeText={setJsonText}
              autoCapitalize="none"
              autoCorrect={false}
              textAlignVertical="top"
            />
          </View>
        </ScrollView>

        <View
          style={[
            styles.footer,
            Platform.OS !== 'ios' && { paddingBottom: Math.max(insets.bottom, Spacing.lg) },
          ]}
        >
          <TouchableOpacity
            style={[styles.importButton, !jsonText.trim() && styles.importButtonDisabled]}
            onPress={handleImport}
          >
            <Ionicons name="sparkles" size={18} color="#FFFFFF" />
            <Text style={styles.importText}>
              {onImportPlanned ? 'Validate & Preview' : 'Import Timetable'}
            </Text>
          </TouchableOpacity>
        </View>

        {showDatePicker && (
          <DateTimePicker
            value={parsedEffective}
            mode="date"
            display={Platform.OS === 'ios' ? 'spinner' : 'default'}
            themeVariant="dark"
            onChange={(event, selectedDate) => {
              if (Platform.OS === 'android') setShowDatePicker(false);
              if (event.type === 'dismissed' || !selectedDate) {
                setShowDatePicker(false);
                return;
              }
              setEffectiveDate(formatDate(selectedDate));
              if (Platform.OS === 'ios') setShowDatePicker(false);
            }}
          />
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.dark.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: Spacing.lg,
    paddingTop: Spacing['2xl'],
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
  },
  title: {
    fontSize: Typography.size.xl,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  closeButton: {
    padding: Spacing.xs,
  },
  scroll: {
    flex: 1,
    padding: Spacing.lg,
  },
  step: {
    marginBottom: Spacing.xl,
  },
  stepLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.brand,
    letterSpacing: Typography.letterSpacing.wider,
    marginBottom: Spacing.xs,
  },
  stepTitle: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    marginBottom: Spacing.xs,
  },
  stepDesc: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textSecondary,
    marginBottom: Spacing.md,
    lineHeight: 20,
  },
  modeRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  modeBtn: {
    flex: 1,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.md,
  },
  modeBtnActive: {
    backgroundColor: Colors.brandWash,
    borderColor: Colors.brand,
  },
  modeBtnTitle: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textSecondary,
  },
  modeBtnTitleActive: {
    color: Colors.brand,
  },
  modeBtnSub: {
    fontSize: 11,
    color: Colors.dark.textMuted,
    marginTop: 2,
  },
  warningNote: {
    flexDirection: 'row',
    gap: Spacing.xs,
    backgroundColor: Colors.warningBg,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  warningNoteText: {
    flex: 1,
    fontSize: Typography.size.xs,
    color: Colors.warning,
    lineHeight: 17,
  },
  dateHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: Spacing.xs,
  },
  wholeSemBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  wholeSemText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
  },
  dateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.md,
    marginTop: Spacing.xs,
  },
  dateBtnText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  metaText: {
    fontSize: 11,
    color: Colors.dark.textMuted,
    marginTop: 4,
  },
  supersedeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginTop: Spacing.sm,
  },
  supersedeText: {
    fontSize: Typography.size.xs,
    color: Colors.warning,
  },
  copyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.brandWash,
    borderWidth: 1,
    borderColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
  },
  copyText: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.semibold,
    color: Colors.brand,
  },
  jsonInput: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.md,
    color: Colors.dark.text,
    fontFamily: Typography.fontFamily.mono,
    fontSize: Typography.size.sm,
    minHeight: 180,
  },
  footer: {
    padding: Spacing.lg,
    paddingBottom: Spacing['2xl'],
    borderTopWidth: 1,
    borderTopColor: Colors.dark.border,
  },
  importButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.base,
  },
  importButtonDisabled: {
    opacity: 0.4,
  },
  importText: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.bold,
    color: '#FFFFFF',
  },
});

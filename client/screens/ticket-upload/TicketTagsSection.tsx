import React, { useMemo } from 'react';
import { TextInput, TouchableOpacity, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useI18n } from '@/contexts/I18nProvider';
import { ThemedText } from '@/components/ThemedText';
import { COMMON_TAGS, getPresetTagLabel } from '@/constants/tags';
import type { Theme } from '@/constants/theme';
import { createStyles } from './styles';

export interface TagSuggestion {
  id: string;
  name: string;
}

interface Props {
  theme: Theme;
  tagInput: string;
  tagNames: string[];
  filteredTags: TagSuggestion[];
  showTagSuggestions: boolean;
  aiServiceEnabled: boolean;
  suggestedTags: string[];
  onTagInputChange: (text: string) => void;
  onAddTag: (tag?: string) => void;
  onRemoveTag: (tag: string) => void;
  onAddSuggestedTag: (tag: string) => void;
  onDismissSuggestedTag: (tag: string) => void;
}

/** 标签输入、匹配建议、AI 推荐与常用标签的纯展示区。 */
export function TicketTagsSection({
  theme,
  tagInput,
  tagNames,
  filteredTags,
  showTagSuggestions,
  aiServiceEnabled,
  suggestedTags,
  onTagInputChange,
  onAddTag,
  onRemoveTag,
  onAddSuggestedTag,
  onDismissSuggestedTag,
}: Props) {
  const { t } = useI18n();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <View style={styles.section}>
      <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
        {t("标签")}
      </ThemedText>

      <View style={styles.tagInputRow}>
        <TextInput
          style={styles.tagInput}
          value={tagInput}
          onChangeText={onTagInputChange}
          placeholder={t("输入标签")}
          placeholderTextColor={theme.textMuted}
          onSubmitEditing={() => onAddTag()}
          returnKeyType="done"
        />
        <TouchableOpacity style={styles.addTagBtn} onPress={() => onAddTag()}>
          <FontAwesome6 name="plus" size={16} color={theme.onAccent} />
        </TouchableOpacity>
      </View>

      {showTagSuggestions && filteredTags.length > 0 && (
        <View style={styles.tagSuggestions}>
          {filteredTags.slice(0, 5).map(tag => (
            <TouchableOpacity
              key={tag.id}
              style={styles.tagSuggestionItem}
              onPress={() => onAddTag(tag.name)}
            >
              <ThemedText variant="small" color={theme.accent}>{tag.name}</ThemedText>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {tagNames.length > 0 && (
        <View style={styles.tagList}>
          {tagNames.map((tag, index) => (
            <View key={`${tag}-${index}`} style={styles.tagItem}>
              <ThemedText variant="small" color={theme.accent}>{getPresetTagLabel(tag, t)}</ThemedText>
              <TouchableOpacity
                onPress={() => onRemoveTag(tag)}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={styles.tagRemoveBtn}
              >
                <FontAwesome6 name="xmark" size={12} color={theme.accent} />
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}

      {aiServiceEnabled && suggestedTags.length > 0 && (
        <View style={styles.suggestedTagsSection}>
          <View style={styles.suggestedTagsHeader}>
            <FontAwesome6 name="wand-magic-sparkles" size={12} color={theme.accent} />
            <ThemedText variant="caption" color={theme.accent} style={{ marginLeft: 4 }}>
              {t("AI推荐标签")}
            </ThemedText>
          </View>
          <View style={styles.suggestedTagsList}>
            {suggestedTags.map((tag, index) => (
              <View key={`${tag}-${index}`} style={styles.suggestedTagItem}>
                <TouchableOpacity style={styles.suggestedTagAdd} onPress={() => onAddSuggestedTag(tag)}>
                  <FontAwesome6 name="plus" size={8} color={theme.accent} style={{ marginRight: 4 }} />
                  <ThemedText variant="small" color={theme.accent}>{tag}</ThemedText>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.suggestedTagDismiss}
                  onPress={() => onDismissSuggestedTag(tag)}
                >
                  <FontAwesome6 name="xmark" size={8} color={theme.textMuted} />
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </View>
      )}

      <View style={styles.commonTagsRow}>
        <ThemedText variant="caption" color={theme.textMuted}>{t("常用:")}</ThemedText>
        {COMMON_TAGS.filter(tag => !tagNames.includes(tag.key)).slice(0, 4).map(tag => (
          <TouchableOpacity
            key={tag.id}
            style={styles.commonTagBtn}
            onPress={() => onAddTag(tag.key)}
          >
            <ThemedText variant="caption" color={theme.textSecondary}>{getPresetTagLabel(tag.key, t)}</ThemedText>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

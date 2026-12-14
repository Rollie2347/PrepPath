import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import calcPage from '../../assets/web/calculator.html';
import type { CalcInit, CalcMessage } from '../../web/calculator/types';
import { useTheme } from '@/hooks/use-theme';
import { useWebAsset } from '@/hooks/use-web-asset';
import { getCalc, saveCalcDoc } from '@/state/calculator';

/**
 * Graphing calculator. The whole tool (typeset input, keypad, graph) is the bundled page
 * assets/web/calculator.html, built from web/calculator by `npm run build:web`.
 */
export default function CalculatorScreen() {
  const theme = useTheme();
  const dark = useColorScheme() === 'dark';
  const page = useWebAsset(calcPage);
  // Read once: the page owns the document while it is open.
  const [init] = useState<CalcInit>(() => {
    const s = getCalc();
    return { doc: s.doc, preload: s.preload ?? undefined, dark };
  });

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Close calculator">
          <SymbolView name="xmark" tintColor={theme.textSecondary} size={20} />
        </Pressable>
        <Text style={[styles.title, { color: theme.text }]}>Graphing calculator</Text>
      </View>
      {page ? (
        <WebView
          originWhitelist={['*']}
          source={{ uri: page }}
          injectedJavaScriptBeforeContentLoaded={`window.CALC_INIT=${JSON.stringify(init)};true;`}
          onMessage={(e) => {
            const msg = JSON.parse(e.nativeEvent.data) as CalcMessage;
            if (msg.type === 'state') saveCalcDoc(msg.doc);
          }}
          style={{ flex: 1, backgroundColor: theme.background }}
          scrollEnabled={false}
          bounces={false}
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
          allowsLinkPreview={false}
          textInteractionEnabled={false}
        />
      ) : (
        <ActivityIndicator style={{ flex: 1 }} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10 },
  title: { flex: 1, fontSize: 17, fontWeight: '800' },
});

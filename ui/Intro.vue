<script setup lang="ts">
import { UiCard } from '@bwp91/plugin-ui-kit'
</script>

<template>
  <p>
    Enter your SmartHQ username and password on the next page.
  </p>
  <UiCard title="Good to Know">
    <ul class="uk-steps">
      <li>
        When GE asks you to accept new terms during the login, the plugin accepts them for you and writes a warning in the log. You can
        read the terms in the SmartHQ app or on GE's site.
      </li>
    </ul>
  </UiCard>
</template>

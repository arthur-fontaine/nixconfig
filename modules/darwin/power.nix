{ ... }:
{
  # On the power adapter the Mac never idle-sleeps, even with the display off and the
  # session locked, so agent runs go on; closing the lid still sleeps it (SleepDisabled
  # stays 0). This is System Settings > Battery > Options > "Prevent automatic sleeping
  # on power adapter when the display is off". Toggling Doorstopper (pmset disablesleep)
  # on Dec 2 left the adapter's System Sleep Timer at 1 min. Battery keeps macOS's timer.
  system.activationScripts.postActivation.text = ''
    /usr/bin/pmset -c sleep 0
  '';
}

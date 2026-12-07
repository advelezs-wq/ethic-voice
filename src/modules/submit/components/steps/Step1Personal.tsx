"use client";

import { useEffect, useState } from "react";
import { useFormContext, Controller } from "react-hook-form";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { CompleteFormData } from "../../lib/schemas/ethicline.schema";
import {
  DEPARTMENTS,
  GENDERS,
  POSITIONS,
  WORK_RELATIONSHIPS,
  YES_NO_OPTIONS,
} from "../../constants/ethicline.constants";
import {
  getPublicAreaOptions,
  getPublicPositionOptions,
} from "@/actions/org-structure.actions";
import { Switch, RadioGroup, Radio, Textarea } from "@heroui/react";

import { unwrap } from "@/lib/actions/action-result";
interface Step1PersonalProps {
  organizationId: string;
}

export function Step1Personal({ organizationId }: Step1PersonalProps) {
  const { control, watch } = useFormContext<CompleteFormData>();
  const isAnonymous = watch("isAnonymous");
  const consultedBefore = watch("consultedBefore");

  // Áreas y cargos son configurables por organización (Grow/Grow Pro); si la
  // organización no tiene catálogo propio, el server action ya devuelve la
  // lista global por defecto (DEPARTMENTS/POSITIONS), usada aquí como
  // estado inicial para no bloquear el render mientras carga.
  const [departments, setDepartments] = useState<string[]>(DEPARTMENTS);
  const [positions, setPositions] = useState<string[]>(POSITIONS);

  useEffect(() => {
    let active = true;
    Promise.all([
      unwrap(getPublicAreaOptions(organizationId)),
      unwrap(getPublicPositionOptions(organizationId)),
    ]).then(([areas, posts]) => {
      if (!active) return;
      setDepartments(areas);
      setPositions(posts);
    });
    return () => {
      active = false;
    };
  }, [organizationId]);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-4 text-lg font-semibold text-ev-night">Denunciante</h3>

        <div className="mb-4 rounded-xl border border-lime-200 bg-lime-50/80 p-3">
          <p className="text-xs leading-relaxed text-ev-ink">
            Puedes activar el anonimato para ocultar tu identidad durante el
            proceso. Solo comparte datos personales si deseas recibir contacto
            de seguimiento directo.
          </p>
        </div>

        <Controller
          name="isAnonymous"
          control={control}
          render={({ field }) => (
            <Switch
              isSelected={field.value}
              onValueChange={field.onChange}
              classNames={{
                base: "max-w-full",
                wrapper: "bg-gray-300 group-data-[selected=true]:bg-ev-night",
                thumb: "bg-white",
              }}
              className="mb-6"
            >
              <span className="text-sm font-medium">Mantener el anonimato</span>
            </Switch>
          )}
        />

        {!isAnonymous && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Controller
              name="reporter.firstName"
              control={control}
              render={({ field, fieldState }) => (
                <Input
                  {...field}
                  label="Nombre"
                  placeholder="Tu nombre"
                  isInvalid={!!fieldState.error}
                  errorMessage={fieldState.error?.message}
                  isRequired
                />
              )}
            />

            <Controller
              name="reporter.lastName"
              control={control}
              render={({ field, fieldState }) => (
                <Input
                  {...field}
                  label="Apellido(s)"
                  placeholder="Tus apellidos"
                  isInvalid={!!fieldState.error}
                  errorMessage={fieldState.error?.message}
                  isRequired
                />
              )}
            />

            <Controller
              name="reporter.gender"
              control={control}
              render={({ field, fieldState }) => (
                <Select
                  label="Género"
                  placeholder="Selecciona tu género"
                  selectedKeys={field.value ? [field.value] : []}
                  onSelectionChange={(keys) =>
                    field.onChange(Array.from(keys)[0])
                  }
                  isInvalid={!!fieldState.error}
                  errorMessage={fieldState.error?.message}
                  isRequired
                >
                  {GENDERS.map((gender) => (
                    <SelectItem key={gender.value}>{gender.label}</SelectItem>
                  ))}
                </Select>
              )}
            />

            <Controller
              name="reporter.email"
              control={control}
              render={({ field, fieldState }) => (
                <Input
                  {...field}
                  type="email"
                  label="E-mail personal"
                  placeholder="correo@ejemplo.com"
                  isInvalid={!!fieldState.error}
                  errorMessage={fieldState.error?.message}
                  isRequired
                />
              )}
            />

            <Controller
              name="reporter.idDocument"
              control={control}
              render={({ field }) => (
                <Input
                  {...field}
                  label="Documento o cédula"
                  placeholder="Número de documento"
                />
              )}
            />

            <Controller
              name="reporter.phone"
              control={control}
              render={({ field }) => (
                <Input
                  {...field}
                  type="tel"
                  label="Teléfono"
                  placeholder="+57 300 123 4567"
                />
              )}
            />
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-2 text-lg font-semibold text-ev-night">Denunciado</h3>
        <p className="mb-4 text-sm text-ev-mute">
          Si no conoce al denunciado, escriba &quot;No especificado&quot; en los
          campos de nombre.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Controller
            name="reported.firstName"
            control={control}
            render={({ field, fieldState }) => (
              <Input
                {...field}
                label="Nombre"
                placeholder="Nombre del denunciado"
                isInvalid={!!fieldState.error}
                errorMessage={fieldState.error?.message}
                isRequired
              />
            )}
          />

          <Controller
            name="reported.lastName"
            control={control}
            render={({ field, fieldState }) => (
              <Input
                {...field}
                label="Apellido(s)"
                placeholder="Apellidos del denunciado"
                isInvalid={!!fieldState.error}
                errorMessage={fieldState.error?.message}
                isRequired
              />
            )}
          />

          <Controller
            name="reported.department"
            control={control}
            render={({ field, fieldState }) => (
              <Select
                label="Área o sector"
                placeholder="Selecciona el área"
                selectedKeys={field.value ? [field.value] : []}
                onSelectionChange={(keys) =>
                  field.onChange(Array.from(keys)[0])
                }
                isInvalid={!!fieldState.error}
                errorMessage={fieldState.error?.message}
                isRequired
              >
                {departments.map((dept) => (
                  <SelectItem key={dept}>{dept}</SelectItem>
                ))}
              </Select>
            )}
          />

          <Controller
            name="reported.position"
            control={control}
            render={({ field, fieldState }) => (
              <Select
                label="Cargo o puesto"
                placeholder="Selecciona el cargo"
                selectedKeys={field.value ? [field.value] : []}
                onSelectionChange={(keys) =>
                  field.onChange(Array.from(keys)[0])
                }
                isInvalid={!!fieldState.error}
                errorMessage={fieldState.error?.message}
                isRequired
              >
                {positions.map((pos) => (
                  <SelectItem key={pos}>{pos}</SelectItem>
                ))}
              </Select>
            )}
          />
        </div>
      </div>

      <div>
        <h3 className="mb-4 text-lg font-semibold text-ev-night">
          Información adicional
        </h3>

        <div className="space-y-6">
          <Controller
            name="workRelationship"
            control={control}
            render={({ field, fieldState }) => (
              <Select
                label="Relación laboral con la empresa a la cual enviarás la denuncia"
                placeholder="Selecciona tu relación laboral"
                selectedKeys={field.value ? [field.value] : []}
                onSelectionChange={(keys) =>
                  field.onChange(Array.from(keys)[0])
                }
                isInvalid={!!fieldState.error}
                errorMessage={fieldState.error?.message}
                isRequired
                className="max-w-md"
              >
                {WORK_RELATIONSHIPS.map((relationship) => (
                  <SelectItem key={relationship.value}>{relationship.label}</SelectItem>
                ))}
              </Select>
            )}
          />

          <Controller
            name="consultedBefore"
            control={control}
            render={({ field, fieldState }) => (
              <RadioGroup
                label="¿Has consultado esto con otro miembro de la organización?"
                value={field.value}
                onValueChange={field.onChange}
                isInvalid={!!fieldState.error}
                errorMessage={fieldState.error?.message}
                isRequired
                orientation="horizontal"
              >
                {YES_NO_OPTIONS.map((option) => (
                  <Radio
                    key={option.value}
                    value={option.value}
                    classNames={{
                      base: "m-0 rounded-lg border-2 border-slate-300 bg-white px-3 py-2 transition-colors hover:border-emerald-500 data-[selected=true]:border-emerald-600 data-[selected=true]:bg-emerald-50",
                      wrapper:
                        "border-2 border-slate-400 group-data-[selected=true]:border-emerald-600",
                      control: "bg-emerald-600",
                    }}
                  >
                    {option.label}
                  </Radio>
                ))}
              </RadioGroup>
            )}
          />

          {consultedBefore === "si" && (
            <Controller
              name="consultationDetails"
              control={control}
              render={({ field, fieldState }) => (
                <Textarea
                  {...field}
                  label="Detalles de la consulta"
                  placeholder="Proporciona detalles sobre con quién consultaste y qué respuesta recibiste"
                  isInvalid={!!fieldState.error}
                  errorMessage={fieldState.error?.message}
                  isRequired
                  minRows={3}
                  maxRows={6}
                />
              )}
            />
          )}
        </div>
      </div>

      <div className="rounded-xl border border-ev-night/10 bg-ev-paper p-3">
        <p className="text-xs leading-relaxed text-ev-mute">
          Recomendación de seguridad: evita incluir contraseñas, datos
          bancarios completos o información de terceros no relacionada con el
          hecho reportado.
        </p>
      </div>
    </div>
  );
}
